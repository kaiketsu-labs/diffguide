import { createHash } from 'node:crypto';

/** One line of a file's diff: `old` and `new` are its line numbers on each side, absent on the side it does not exist. */
export interface DiffLine { readonly old?: number; readonly new?: number; readonly kind: 'added' | 'removed' | 'context' }

/** Every line a unified diff without file headers shows, as GitLab's `/diffs` endpoint returns it. */
export function diffLines(diff: string): readonly DiffLine[] {
  const lines: DiffLine[] = [];
  let oldLine = 0;
  let newLine = 0;
  for (const text of diff.split('\n')) {
    const hunk = /^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@/u.exec(text);
    if (hunk !== null) {
      oldLine = Number(hunk[1]);
      newLine = Number(hunk[2]);
      continue;
    }
    if (text.startsWith('+')) lines.push({ new: newLine++, kind: 'added' });
    else if (text.startsWith('-')) lines.push({ old: oldLine++, kind: 'removed' });
    else if (text.startsWith(' ')) lines.push({ old: oldLine++, new: newLine++, kind: 'context' });
  }
  return lines;
}

/** The diff line at `line` on `side`; lines outside every hunk are unchanged, so their other number follows from the hunks before them. */
export function lineAt(lines: readonly DiffLine[], side: 'LEFT' | 'RIGHT', line: number): DiffLine {
  const found = lines.find((entry) => (side === 'LEFT' ? entry.old : entry.new) === line);
  if (found !== undefined) return found;
  let offset = 0;
  for (const entry of lines) {
    const at = side === 'LEFT' ? entry.old : entry.new;
    if (at !== undefined && at > line) break;
    if (entry.kind === 'added') offset += 1;
    if (entry.kind === 'removed') offset -= 1;
  }
  return side === 'LEFT' ? { old: line, new: line + offset, kind: 'context' } : { old: line - offset, new: line, kind: 'context' };
}

/** GitLab's id for a diff line: the path's SHA-1, then the line's old and new positions; a line missing on one side takes that side's next line number. */
export function lineCode(path: string, lines: readonly DiffLine[], line: DiffLine): string {
  const hash = createHash('sha1').update(path).digest('hex');
  const index = lines.indexOf(line);
  const next = (side: 'old' | 'new'): number => {
    for (let at = index; at >= 0 && at < lines.length; at++) {
      const value = lines[at]?.[side];
      if (value !== undefined) return value;
    }
    const before = lines.slice(0, Math.max(index, 0)).reverse().find((entry) => entry[side] !== undefined)?.[side];
    return before === undefined ? 1 : before + 1;
  };
  return `${hash}_${line.old ?? next('old')}_${line.new ?? next('new')}`;
}

/** The `position` fields GitLab needs for a comment on `lines` of `path` on `side`, or on the whole file without `range`. */
export function commentPosition(path: string, diff: string, side: 'LEFT' | 'RIGHT', range: { readonly start: number; readonly end: number } | undefined): Record<string, unknown> {
  if (range === undefined) return { position_type: 'file', old_path: path, new_path: path };
  const lines = diffLines(diff);
  const end = lineAt(lines, side, range.end);
  const single = { position_type: 'text', old_path: path, new_path: path, ...(end.old === undefined ? {} : { old_line: end.old }), ...(end.new === undefined ? {} : { new_line: end.new }) };
  if (range.start >= range.end) return single;
  const start = lineAt(lines, side, range.start);
  const point = (line: DiffLine): Record<string, unknown> => ({
    line_code: lineCode(path, lines, line),
    type: line.kind === 'added' ? 'new' : line.kind === 'removed' ? 'old' : null,
    ...(line.old === undefined ? {} : { old_line: line.old }),
    ...(line.new === undefined ? {} : { new_line: line.new }),
  });
  return { ...single, line_range: { start: point(start), end: point(end) } };
}
