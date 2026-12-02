/** Small pieces the header's components share. */
import { type KeyboardEvent, type ReactNode, memo, useRef } from 'react';
import { icons } from '../../icons.js';
import { type StateShape, checkStates, labelIcon, labels, relativeTime, stateShapes } from '../dom.js';
import { stopAsking } from '../menus.js';
import { ui } from '../state.js';
import { elapsed } from '../status.js';
import type { Ask, CheckState, ReviewerState } from '../types.js';

const parsed = new Map<string, { readonly viewBox: string; readonly inner: string }>();

/** One of the page's SVG icons as an `<svg>` of its own, with no wrapper. */
export function Icon({ svg, className }: { readonly svg: string; readonly className?: string }): ReactNode {
  let icon = parsed.get(svg);
  if (!icon) {
    icon = { viewBox: /viewBox="([^"]*)"/u.exec(svg)?.[1] ?? '0 0 16 16', inner: svg.slice(svg.indexOf('>') + 1, svg.lastIndexOf('</svg>')) };
    parsed.set(svg, icon);
  }
  return <svg viewBox={icon.viewBox} aria-hidden="true" className={className} dangerouslySetInnerHTML={{ __html: icon.inner }} />;
}

/** A button's label, led by the icon the page gives that label. */
export function Labeled({ label, svg = labelIcon(label) }: { readonly label: string; readonly svg?: string | undefined }): ReactNode {
  return <>{svg === undefined ? null : <Icon svg={svg} />}{label}</>;
}

/** An element whose children DOM code builds; they are built again only when `version` changes. */
export const Built = memo(function Built({ as: Tag, id, className, make }: { readonly as: 'div' | 'ul' | 'span'; readonly id?: string; readonly className?: string; readonly make: () => Node[]; readonly version: string }): ReactNode {
  return <Tag id={id} className={className} ref={(node: HTMLElement | null) => { if (node) node.replaceChildren(...make()); }} />;
}, (before, after) => before.version === after.version);

/** A run's time on screen; the page's clock rewrites it every second, so React leaves its text to the ref. */
export function Elapsed({ since }: { readonly since: number }): ReactNode {
  return <span className="time" data-since={since} ref={(node) => { if (node) node.textContent = elapsed(since); }} />;
}

/** A time such as "5m ago"; the page's clock rewrites it every minute. */
export function When({ iso }: { readonly iso: string }): ReactNode {
  if (Number.isNaN(Date.parse(iso))) return null;
  return <time className="when" dateTime={iso} title={new Date(iso).toLocaleString()} ref={(node) => { if (node) node.textContent = relativeTime(iso); }} />;
}

/** Pulsing bars that hold a slot's place until the code host sends its content, one per width in percent. */
export function Placeholders({ widths }: { readonly widths: readonly number[] }): ReactNode {
  return <>{widths.map((width, index) => <span key={index} className="skeleton" style={{ width: width + '%' }} />)}</>;
}

export function StateIcon({ shape, tone, label }: { readonly shape: StateShape; readonly tone: string; readonly label?: string }): ReactNode {
  return <span className={'state-icon ' + tone} {...label === undefined ? {} : { title: label, role: 'img', 'aria-label': label }}><Icon svg={stateShapes[shape]} /></span>;
}

/** A reviewer or a check: its state icon, its name or link, the state in words for reviewers, and its tools. */
export function StatusRow({ state, name, url, tools, note = '' }: { readonly state: ReviewerState | CheckState; readonly name: string; readonly url?: string | undefined; readonly tools?: readonly ReactNode[]; readonly note?: string }): ReactNode {
  const [shape, tone, label] = labels[state];
  return <li className="row">
    <StateIcon shape={shape} tone={tone} label={label} />
    {url ? <a href={url}>{name}</a> : <span>{name}</span>}
    {checkStates.has(state) ? null : <span className="muted">{label + note}</span>}
    {tools?.length ? <span className="reviewer-tools">{tools}</span> : null}
  </li>;
}

/** A quiet icon button beside a row, named by its tip; `busy` also makes it a PR action that waits for the extension. */
export function ToolButton({ svg, tip, onClick, busy }: { readonly svg: string; readonly tip: string; readonly onClick: () => void; readonly busy?: boolean }): ReactNode {
  return <button title={tip} aria-label={tip} {...busy === undefined ? {} : { 'data-pr-action': '', disabled: busy }} onClick={onClick}><Icon svg={svg} /></button>;
}

/** The key handling of the page's text areas: Cmd or Ctrl and Enter send, Escape cancels. */
export const sendOrCancel = (send: () => void, cancel: () => void) => (event: KeyboardEvent): void => {
  if (event.key === 'Enter' && (event.metaKey || event.ctrlKey)) { event.preventDefault(); send(); } else if (event.key === 'Escape') cancel();
};

/** Claude's question with a field for the answer, as the conflict and sync questions show it. */
export function AnswerForm({ id, title, question, placeholder, note, sendLabel, onSend, onCancel }: {
  readonly id: string; readonly title: string; readonly question: string; readonly placeholder: string; readonly note?: string; readonly sendLabel: string;
  readonly onSend: (text: string) => void; readonly onCancel: () => void;
}): ReactNode {
  const area = useRef<HTMLTextAreaElement>(null);
  const answer = (): void => {
    const field = area.current;
    if (!field) return;
    if (!field.value.trim()) { field.focus(); return; }
    onSend(field.value);
    field.value = '';
  };
  return <>
    <div className="strip">{title}</div>
    <div id={id + '-reply'} className="msg-text" dangerouslySetInnerHTML={{ __html: question }} />
    <textarea id={id + '-answer'} ref={area} aria-label="Your answer" placeholder={placeholder} />
    <div className="row composer-actions">
      <span className={note === undefined ? 'gap' : 'muted gap'}>{note}</span>
      <button id={id + '-cancel'} className="quiet" onClick={onCancel}><Icon svg={icons.close} />Cancel</button>
      <button id={id + '-send'} className="agent" onClick={answer}><Icon svg={icons.agentFix} />{sendLabel}</button>
    </div>
  </>;
}

/** The question on the left, Cancel and the confirm button on the right. */
export function AskRow({ ask }: { readonly ask: Ask }): ReactNode {
  return <div className="row ask-row">
    <span className="muted gap">{ask.question}</span>
    <span className="ask-buttons">
      <button onClick={stopAsking} className="quiet"><Labeled label="Cancel" /></button>
      <button className="primary" data-pr-action="" disabled={ui.busy} onClick={() => { stopAsking(); ask.send(); }}><Labeled label={ask.label} /></button>
    </span>
  </div>;
}
