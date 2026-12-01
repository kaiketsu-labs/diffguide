/** The name line every message and timeline event starts with: avatar, name, then the mode or verb and the time, and hover tools at the right. */
import { el } from '../dom.js';

/** `parts` are the muted words after the name, such as the mode, verb and time; they are joined with " · ". `tools` show on hover or focus. */
export function nameLine(avatar: HTMLElement, name: string | undefined, parts: readonly (string | HTMLElement)[], options: { readonly agent?: boolean; readonly tools?: HTMLElement } = {}): HTMLElement {
  const head = el('div', 'msg-head');
  const meta = el('span', 'msg-meta');
  parts.forEach((part, index) => {
    if (index > 0) meta.append(' · ');
    meta.append(part);
  });
  head.append(avatar, ...name === undefined ? [] : [el('b', 'msg-name' + (options.agent ? ' agent' : ''), name)], meta, ...options.tools ? [options.tools] : []);
  return head;
}
