/** Text fields that post to GitHub, with @mention completion. */
import { button, el } from '../dom.js';
import { previewTabs } from '../messages.js';
import { received, ui } from '../state.js';
import { textarea } from '../threads/composer.js';
import { post } from '../transport.js';

export const renderedPreviews = new Map<string, { readonly text: string; readonly html?: string }>();
let mentionsAsked = false;

/** A text box for GitHub with a quiet Preview toggle in its corner (also Shift+Cmd/Ctrl+V), and @mention completion. */
export function githubField(key: string, value: string, placeholder: string, onInput: (value: string) => void, onSubmit: () => void, onCancel: () => void): HTMLElement {
  let text = value;
  const wrap = el('div', 'field');
  const toggle = (): void => {
    if (previewTabs.has(key)) previewTabs.delete(key);
    else {
      previewTabs.add(key);
      if (text.trim() && renderedPreviews.get(key)?.text !== text) {
        renderedPreviews.set(key, { text });
        post({ action: 'markdown', form: key, text });
      }
    }
    draw();
    if (previewTabs.has(key)) wrap.querySelector<HTMLElement>('.field-preview')?.focus();
    else wrap.querySelector('textarea')?.focus();
  };
  wrap.addEventListener('keydown', (event) => {
    if ((event.metaKey || event.ctrlKey) && event.shiftKey && event.key.toLowerCase() === 'v') { event.preventDefault(); toggle(); }
  });
  const draw = (): void => {
    const showing = previewTabs.has(key);
    const switcher = button('Preview', toggle, 'quiet field-preview');
    switcher.setAttribute('aria-pressed', String(showing));
    if (showing) {
      const box = el('div', 'md-preview msg-text');
      box.dataset.preview = key;
      const shown = renderedPreviews.get(key);
      if (!text.trim()) box.append(el('span', 'muted', 'Nothing to preview.'));
      else if (shown?.html === undefined) box.append(el('span', 'muted', 'Loading preview…'));
      else box.innerHTML = shown.html;
      wrap.replaceChildren(box, switcher);
    } else {
      const area = textarea(key, text, placeholder, (next) => { text = next; onInput(next); }, onSubmit, onCancel);
      attachMentions(area, wrap);
      wrap.replaceChildren(area, switcher);
    }
  };
  draw();
  return wrap;
}

/** People to @mention: who can be assigned, plus everyone on this PR. */
function mentionCandidates(): string[] {
  const names = new Set(ui.pickerOptions?.users ?? []);
  const state = received.current;
  for (const item of state?.conversation?.timeline ?? []) if (item.kind !== 'event') names.add(item.author);
  for (const thread of state?.github ?? []) for (const entry of thread.messages) names.add(entry.author);
  for (const reviewer of state?.details?.reviewers ?? []) if (reviewer.team === undefined) names.add(reviewer.name);
  if (state) names.add(state.author);
  names.delete('ghost');
  names.delete(state?.conversation?.viewerLogin ?? '');
  return [...names].sort((a, b) => a.localeCompare(b));
}

/** Complete `@name` from `mentionCandidates` while typing; arrows pick, Enter or Tab inserts, Escape closes. */
export function attachMentions(area: HTMLTextAreaElement, wrap: HTMLElement): void {
  let list: HTMLElement | undefined;
  let matches: string[] = [];
  let at = 0;
  const close = (): void => { list?.remove(); list = undefined; };
  const query = (): { start: number; text: string } | undefined => {
    const match = /(?:^|[\s(])@([\w-]*)$/u.exec(area.value.slice(0, area.selectionStart));
    const typed = match?.[1];
    return typed === undefined ? undefined : { start: area.selectionStart - typed.length, text: typed.toLowerCase() };
  };
  const choose = (login: string): void => {
    const typed = query();
    if (!typed) return;
    area.setRangeText(login + ' ', typed.start, area.selectionStart, 'end');
    area.dispatchEvent(new Event('input'));
    close();
    area.focus();
  };
  const show = (): void => {
    const typed = query();
    if (!ui.pickerOptions && !mentionsAsked) { mentionsAsked = true; post({ action: 'picker-options' }); }
    matches = typed === undefined ? [] : mentionCandidates().filter((login) => login.toLowerCase().startsWith(typed.text)).slice(0, 8);
    if (!matches.length) { close(); return; }
    at = Math.min(at, matches.length - 1);
    list ??= el('div', 'mentions');
    list.style.top = area.offsetTop + area.offsetHeight + 2 + 'px';
    list.replaceChildren(...matches.map((login, index) => {
      const option = button('@' + login, () => choose(login));
      option.setAttribute('aria-selected', String(index === at));
      option.addEventListener('mousedown', (event) => event.preventDefault());
      return option;
    }));
    wrap.append(list);
  };
  area.addEventListener('input', (event) => { if (event.isTrusted) { at = 0; show(); } });
  area.addEventListener('keydown', (event) => {
    if (!list) return;
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault();
      at = (at + (event.key === 'ArrowDown' ? 1 : matches.length - 1)) % matches.length;
      show();
    } else if ((event.key === 'Enter' && !event.metaKey && !event.ctrlKey) || event.key === 'Tab') {
      const login = matches[at];
      if (login === undefined) return;
      event.preventDefault();
      event.stopImmediatePropagation();
      choose(login);
    } else if (event.key === 'Escape') {
      event.stopImmediatePropagation();
      close();
    }
  }, { capture: true });
  area.addEventListener('blur', () => { setTimeout(close, 150); });
}
