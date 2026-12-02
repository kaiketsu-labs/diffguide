/** The Files tab's file boxes, drawn by React into `#files` with the same classes and structure as the DOM version. Diff tables are `DiffTable`, which the guide draws too. */
import { type CSSProperties, type MouseEvent, type ReactNode, memo, useSyncExternalStore } from 'react';
import { flushSync } from 'react-dom';
import { type Root, createRoot } from 'react-dom/client';
import type { FileFolder } from '../../../core/fileTree.js';
import type { FileDiff } from '../../../core/unifiedDiff.js';
import { icons } from '../../icons.js';
import { Adopt, IconButton, Shells } from '../bridge.js';
import { guideIntro } from '../guide/model.js';
import { collapsed, hostName, prefs, previewing, received, save } from '../state.js';
import { FileComposerBox, openFileComposer } from '../threads/composer.js';
import { standalone } from '../threads/model.js';
import { ThreadBox } from '../threads/threadBox.js';
import { post } from '../transport.js';
import type { Thread } from '../types.js';
import { DiffTable, tableRows } from './DiffTable.js';
import { fullFile, loadContext, markViewed } from './marks.js';
import { changeBadge, closeFiles, iconNode, localMark, localMarkOf } from './nav.js';
import { mediaNode, previewKind, previewNode, previewOnly } from './preview.js';
import { isLarge, renderFiles } from './render.js';
import { expanded } from './table.js';

/** One file box's input; a new `version` redraws the box, an unchanged one keeps it as it is. */
export interface FileEntry { readonly file: FileDiff; readonly threads: readonly Thread[]; readonly version: string }

/** What a full redraw lays out: the boxes in folders or as one list, then files opened outside the changes. */
export interface FilesLayout {
  readonly generation: number;
  readonly intro: boolean;
  readonly empty: string | undefined;
  readonly tree: FileFolder<FileDiff> | undefined;
  readonly flat: readonly FileDiff[];
  readonly opened: readonly FileDiff[];
}

let root: Root | undefined;
let mounted: 'files' | 'guide' | undefined;
let entries = new Map<string, FileEntry>();
/** Paths whose diff table is still to draw, in page order. */
const waiting = new Set<string>();
const boxElements = new Map<string, HTMLElement>();
/** Each box reads its entry and whether it waits from here, so a change redraws only the boxes it touches, without the list. */
const listeners = new Set<() => void>();
const subscribe = (listener: () => void): (() => void) => { listeners.add(listener); return () => { listeners.delete(listener); }; };
const notify = (): void => { for (const listener of listeners) listener(); };

/** The one React root of `#files`, shared by the Files tab and the Guide; a change of tab starts the new view from nothing. */
export function viewRoot(container: HTMLElement, view: 'files' | 'guide'): Root {
  root ??= createRoot(container);
  if (mounted !== view) { waiting.clear(); boxElements.clear(); mounted = view; }
  return root;
}

/** Which view `#files` shows. */
export function mountedView(): 'files' | 'guide' | undefined {
  return mounted;
}

/** True when a file box shows a diff table, the part a full redraw leaves to later frames. */
export function drawsTable(file: FileDiff): boolean {
  const kind = previewKind(file);
  const showPreview = kind !== undefined && (previewing.has(file.path) || previewOnly(file));
  return !showPreview && !file.binary && file.hunks.length > 0 && collapsed.get(file.path) !== true;
}

/** Lay out every box again; the tables of `wait` paths are drawn later with `drawTables`. */
export function showFiles(container: HTMLElement, next: FilesLayout, nextEntries: Map<string, FileEntry>, wait: readonly string[]): void {
  const target = viewRoot(container, 'files');
  entries = nextEntries;
  waiting.clear();
  for (const path of wait) waiting.add(path);
  flushSync(() => { target.render(<FilesList layout={next} />); notify(); });
}

/** Redraw only the boxes of these entries; every other box stays as it is. */
export function updateFiles(changed: readonly FileEntry[]): void {
  for (const entry of changed) { entries.set(entry.file.path, entry); waiting.delete(entry.file.path); }
  flushSync(notify);
}

/** Draw the tables of `paths` now. */
export function drawTables(paths: Iterable<string>): void {
  let any = false;
  for (const path of paths) any = waiting.delete(path) || any;
  if (any) flushSync(notify);
}

export function waitingPaths(): ReadonlySet<string> {
  return waiting;
}

export function boxOf(path: string): HTMLElement | undefined {
  const box = boxElements.get(path);
  return box?.isConnected ? box : undefined;
}

export function filesMounted(): boolean {
  return mounted === 'files';
}

function FilesList({ layout: shown }: { readonly layout: FilesLayout }): ReactNode {
  const box = (file: FileDiff): ReactNode => entries.has(file.path) ? <FileBox key={'f:' + file.path} path={file.path} /> : null;
  return <>
    {shown.intro ? <Intro generation={shown.generation} /> : null}
    {shown.empty !== undefined ? <p className="muted">{shown.empty}</p> : null}
    {shown.tree ? <FolderChildren folder={shown.tree} depth={0} box={box} /> : shown.flat.map(box)}
    {shown.opened.map(box)}
  </>;
}

const Intro = memo(function Intro(_: { readonly generation: number }): ReactNode {
  return <Adopt node={guideIntro()} />;
});

function FolderChildren({ folder, depth, box }: { readonly folder: FileFolder<FileDiff>; readonly depth: number; readonly box: (file: FileDiff) => ReactNode }): ReactNode {
  const put = (key: string, child: ReactNode): ReactNode => depth === 0 ? child : <div key={key} className="rail-item">{child}</div>;
  return <>
    {folder.folders.map((child) => put('d:' + child.path, <FolderNode key={'d:' + child.path} folder={child} depth={depth} box={box} />))}
    {folder.files.map((file) => put('f:' + file.path, box(file)))}
  </>;
}

function FolderNode({ folder, depth, box }: { readonly folder: FileFolder<FileDiff>; readonly depth: number; readonly box: (file: FileDiff) => ReactNode }): ReactNode {
  const isCollapsed = collapsed.get('folder:' + folder.path) === true;
  const toggle = (): void => { collapsed.set('folder:' + folder.path, !isCollapsed); save(); renderFiles(); };
  const holdsLocal = Object.keys(received.current?.local ?? {}).some((path) => path.startsWith(folder.path + '/'));
  return <section className="tree-node" style={{ '--depth': String(depth) } as CSSProperties}>
    <div className="folder-head node-head" data-folder={folder.path} onClick={toggle}>
      <span className="fold-toggle" title={isCollapsed ? 'Unfold' : 'Fold'} dangerouslySetInnerHTML={{ __html: isCollapsed ? icons.unfold : icons.fold }} />
      <span className="name">{folder.name}</span>
      {holdsLocal ? <Adopt node={localMarkOf('unpushed', `Holds files with work ${hostName()} does not have yet`)} /> : null}
      <span className="muted progress" />
    </div>
    {isCollapsed ? null : <div className="fold-rail" style={{ '--depth': String(depth + 1) } as CSSProperties}>
      <div className="fold-line" title="Fold" onClick={toggle} />
      <FolderChildren folder={folder} depth={depth + 1} box={box} />
    </div>}
  </section>;
}

/** A path as text with a line break allowed after each folder, as `pathParts` in dom.ts. */
export function PathParts({ path }: { readonly path: string }): ReactNode {
  return path.split(/(?<=\/)/u).flatMap((part, index) => index === 0 ? [part] : [<wbr key={index} />, part]);
}

/** A file header's text actions, which show while the pointer or focus is in the header and take no room before. A click on the empty room beside them folds the file. */
export function HeadActions({ toggle, children }: { readonly toggle: () => void; readonly children: ReactNode }): ReactNode {
  return <span className="head-actions" onClick={(event: MouseEvent) => { if (event.target === event.currentTarget) toggle(); }}><span>{children}</span></span>;
}

/** One of a file header's text actions; `title` says more than the label. */
export function HeadAction({ svg, label, title, hidden, onClick }: { readonly svg: string; readonly label: string; readonly title: string; readonly hidden?: boolean; readonly onClick: () => void }): ReactNode {
  return <IconButton className="quiet small" svg={svg} label={label} title={title} hidden={hidden} onClick={onClick} />;
}

/** The comment-on-the-file and open-in-the-editor actions every file header has. */
export function FileHeadActions({ file }: { readonly file: FileDiff }): ReactNode {
  return <>
    <HeadAction svg={icons.comment} label="Comment" title="Comment on the whole file" hidden={!received.atHead || file.change === 'deleted'} onClick={() => openFileComposer(file.path)} />
    <HeadAction svg={icons.openExternal} label="Open file" title="Open in the editor" hidden={file.saved === true} onClick={() => post({ action: 'editor', path: file.path })} />
  </>;
}

/** Preview, or Diff while previewing, for a file that can be previewed and still has a readable diff. */
export function PreviewAction({ file, showPreview }: { readonly file: FileDiff; readonly showPreview: boolean }): ReactNode {
  return <HeadAction svg={showPreview ? icons.file : icons.show} label={showPreview ? 'Diff' : 'Preview'} title={showPreview ? 'Show the changes' : 'Show the file as it renders'} hidden={previewKind(file) === undefined || previewOnly(file)} onClick={() => {
    if (showPreview) previewing.delete(file.path);
    else previewing.add(file.path);
    save();
    renderFiles([file.path]);
  }} />;
}

/** A file's rendered preview, with its threads and draft drawn by React inside the DOM-built page. The parent builds it with `previewNode`, which marks the threads it places before the parent lists the rest. */
export function Preview({ built }: { readonly built: ReturnType<typeof previewNode> }): ReactNode {
  return <><Adopt node={built.node} /><Shells shells={built.shells} /></>;
}

const FileBox = memo(function FileBox({ path }: { readonly path: string }): ReactNode {
  const entry = useSyncExternalStore(subscribe, () => entries.get(path));
  const wait = useSyncExternalStore(subscribe, () => waiting.has(path));
  if (!entry) return null;
  const { file, threads, version } = entry;
  const isCollapsed = collapsed.get(file.path) === true;
  const base = file.path.split('/').at(-1) ?? file.path;
  const shown = prefs.folders ? base : file.path;
  const toggle = (): void => { collapsed.set(file.path, !isCollapsed); save(); renderFiles([file.path]); };
  const whole = fullFile(file);
  const kind = previewKind(file);
  const showPreview = kind !== undefined && (previewing.has(file.path) || previewOnly(file));
  const unresolved = threads.filter((thread) => !thread.resolved).length;
  const themeIcon = received.fileIcons?.byPath[file.path];
  const chip = file.generated ? 'Generated' : isLarge(file) ? 'Large diff' : undefined;

  const placed = new Set(threads.filter((thread) => !standalone(thread)).map((thread) => thread.id));
  const own = threads.filter((thread) => thread.scope === 'file' && standalone(thread) && !placed.has(thread.id));
  const fileDraft = prefs.fileComposer?.path === file.path ? prefs.fileComposer : undefined;
  for (const thread of own) placed.add(thread.id);
  let content: ReactNode = null;
  let table: ReactNode = null;
  let drawn = false;
  if (showPreview && kind === 'media') content = <Adopt node={mediaNode(file)} />;
  else if (file.binary) content = <div className="note muted">Binary file not shown.</div>;
  else if (showPreview) content = <Preview built={previewNode(file, threads, placed)} />;
  else if (!file.hunks.length) content = <div className="note muted">{file.change === 'renamed' ? 'Renamed without changes.' : 'No content changes.'}</div>;
  else if (!isCollapsed && !wait) {
    // The table reads the file as it is when drawn, since its syntax colors may arrive in between.
    const tableFile = received.files?.find((each) => each.path === file.path) ?? file;
    const draft = prefs.composer?.path === file.path ? prefs.composer : undefined;
    table = <DiffTable file={tableFile} rows={tableRows(tableFile, threads, placed, draft)} threads={threads} draft={draft} version={version} />;
    drawn = true;
  }
  // A folded file draws no table of lines; unfolding redraws its box.
  const outside = drawn || showPreview || file.binary || !file.hunks.length ? threads.filter((thread) => !placed.has(thread.id)) : [];

  return <div className={'file' + (isCollapsed ? ' collapsed' : '')} data-path={file.path} ref={(node: HTMLDivElement | null) => { if (node) boxElements.set(file.path, node); }}>
    <div className="file-head">
      <span className={isCollapsed ? 'chevron closed' : 'chevron'} onClick={toggle} />
      {themeIcon ? <Adopt node={iconNode(themeIcon)} /> : null}
      <span className="name" title={file.path} onClick={toggle}><PathParts path={file.oldPath ? file.oldPath + ' → ' + shown : shown} /></span>
      {changeBadge(file).map((node) => <Adopt key="badge" node={node} />)}
      {localMark(file.path).map((node) => <Adopt key="local" node={node} />)}
      <span className="stats">{file.saved
        ? <span className="file-chip" title="This file no longer exists. Showing the code saved with its comments.">Saved code</span>
        : file.change === 'unchanged' ? <span className="file-chip">Not changed</span>
        : <><span className="stat-add">{'+' + file.additions}</span>{' '}<span className="stat-del">{'−' + file.deletions}</span></>}</span>
      {chip === undefined ? null : <span className="file-chip" title={file.generated ? `Generated file. ${hostName()} folds these by default.` : 'Large diff, folded by default.'}>{chip}</span>}
      <HeadActions toggle={toggle}>
        <PreviewAction file={file} showPreview={showPreview} />
        <HeadAction svg={whole ? icons.file : icons.fullFile} label={whole ? 'Diff only' : 'Full file'} title={whole ? 'Show only the changed lines' : 'Show the whole file'}
          hidden={showPreview || file.binary || file.change === 'added' || file.change === 'deleted' || file.change === 'unchanged' || !file.hunks.length || !received.atHead} onClick={() => {
            expanded.set(file.path, whole ? new Map() : new Map(Array.from({ length: file.hunks.length + 1 }, (_, index) => [index, { top: Infinity, bottom: 0 }])));
            loadContext(file);
            renderFiles([file.path]);
          }} />
        <FileHeadActions file={file} />
      </HeadActions>
      <span className="muted comments" title={threads.length > 0 && unresolved !== threads.length ? unresolved + ' open' : undefined}>{threads.length ? threads.length + (threads.length === 1 ? ' thread' : ' threads') : null}</span>
      <label className="viewed"><input type="checkbox" checked={received.viewed.has(file.path)} onChange={(event) => {
        const on = event.currentTarget.checked;
        markViewed(file.path, on);
        post({ action: 'viewed', path: file.path, viewed: on });
        renderFiles([file.path]);
      }} />Viewed</label>
      <span className="head-tools"><button className="icon-button" title="Close" aria-label="Close" hidden={file.change !== 'unchanged' || threads.length > 0} onClick={() => { closeFiles([file.path]); }} dangerouslySetInnerHTML={{ __html: icons.close }} /></span>
    </div>
    {/* A new diff element per version: off screen, only a new one keeps its predecessor's height (keepDiffSizes), a reused one grows and moves the reader. */}
    <div key={version} className="diff" style={{ '--diff-rows': String(file.hunks.reduce((count, hunk) => count + hunk.lines.length + 1, 0)) } as CSSProperties}>
      {own.length || fileDraft ? <div className="file-threads">
        {own.map((thread) => <ThreadBox key={thread.source + ':' + thread.id} thread={thread} />)}
        {fileDraft ? <FileComposerBox draft={fileDraft} /> : null}
      </div> : null}
      {outside.length ? <div className="outside">
        <div className="muted">Comments on lines this diff does not show</div>
        {outside.map((thread) => <ThreadBox key={thread.source + ':' + thread.id} thread={thread} />)}
      </div> : null}
      {content}
      {table}
    </div>
  </div>;
});
