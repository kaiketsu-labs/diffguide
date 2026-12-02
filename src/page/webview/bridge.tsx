/** React pieces that let DOM-built elements and markup live inside a React tree. */
import { type ButtonHTMLAttributes, type ReactNode, memo, useCallback, useState } from 'react';
import { createPortal } from 'react-dom';
import { icons } from '../icons.js';
import { setLabel } from './dom.js';

/** An element DOM code built, and the React content its parent component portals into it. */
export interface Shell { readonly node: HTMLElement; readonly key: string; readonly content: ReactNode }

/** Renders each shell's content into its element, so DOM-built pages hold React parts without roots of their own. */
export function Shells({ shells }: { readonly shells: readonly Shell[] }): ReactNode {
  return <>{shells.map((shell) => createPortal(shell.content, shell.node, shell.key))}</>;
}

/** Shows an element built by DOM code in place, without a wrapper: React renders the same tag and the element's attributes and children move into it. The element's own listeners do not come along. */
export function Adopt({ node }: { readonly node: HTMLElement }): ReactNode {
  const Tag = node.localName as 'div';
  return <Tag ref={(target: HTMLElement | null) => {
    if (!target) return;
    for (const name of target.getAttributeNames()) target.removeAttribute(name);
    for (const attribute of node.attributes) target.setAttribute(attribute.name, attribute.value);
    target.replaceChildren(...node.childNodes);
  }} />;
}

/** An element whose children DOM code builds; they are built again only when `version` changes. */
export const Fill = memo(function Fill({ as: Tag, className, colSpan, make }: { readonly as: 'div' | 'td'; readonly className?: string | undefined; readonly colSpan?: number | undefined; readonly make: () => Node[]; readonly version: string }): ReactNode {
  return <Tag className={className} colSpan={colSpan} ref={(target: HTMLElement | null) => { if (target) target.replaceChildren(...make()); }} />;
}, (before, after) => before.version === after.version);

/** Nodes DOM code builds once when this mounts, with their listeners, in a box that takes no room of its own (`display: contents`). */
export function Mount({ make }: { readonly make: () => Node[] }): ReactNode {
  const [nodes] = useState(make);
  const place = useCallback((target: HTMLElement | null) => { if (target) target.replaceChildren(...nodes); }, [nodes]);
  return <span style={{ display: 'contents' }} ref={place} />;
}

const escapeText = (text: string): string => text.replaceAll('&', '&amp;').replaceAll('<', '&lt;');

/** A button led by an icon, as `iconButton` in dom.ts builds it. */
export function IconButton({ svg, label, title, className, hidden, disabled, onClick }: { readonly svg: string; readonly label: string; readonly title?: string | undefined; readonly className?: string | undefined; readonly hidden?: boolean | undefined; readonly disabled?: boolean | undefined; readonly onClick: () => void }): ReactNode {
  return <button className={className} title={title} hidden={hidden} disabled={disabled} onClick={onClick} dangerouslySetInnerHTML={{ __html: svg + escapeText(label) }} />;
}

/** A text button led by its label's icon, as `button` in dom.ts builds it; other props go to the button. */
export function Button({ label, ...props }: { readonly label: string } & Omit<ButtonHTMLAttributes<HTMLButtonElement>, 'children' | 'dangerouslySetInnerHTML'>): ReactNode {
  return <button {...props} dangerouslySetInnerHTML={{ __html: labelHtml(label) }} />;
}

/** A button that sends to the agent, as `agentButton` in dom.ts builds it. */
export function AgentButton({ intent, label, filled = intent === 'ask', ...props }: { readonly intent: 'ask' | 'implement' | 'draft'; readonly label: string; readonly filled?: boolean } & Omit<ButtonHTMLAttributes<HTMLButtonElement>, 'children' | 'className' | 'dangerouslySetInnerHTML'>): ReactNode {
  const svg = intent === 'ask' ? icons.agentAsk : intent === 'draft' ? icons.agentDraft : icons.agentImplement;
  return <button {...props} className={filled ? 'agent' : 'agent-outline'} dangerouslySetInnerHTML={{ __html: svg + escapeText(label) }} />;
}

function labelHtml(label: string): string {
  const probe = document.createElement('span');
  setLabel(probe, label);
  return probe.innerHTML;
}
