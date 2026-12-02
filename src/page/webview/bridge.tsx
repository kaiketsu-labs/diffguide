/** React pieces that let DOM-built elements and markup live inside a React tree. */
import { type ReactNode, memo } from 'react';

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

const escapeText = (text: string): string => text.replaceAll('&', '&amp;').replaceAll('<', '&lt;');

/** A button led by an icon, as `iconButton` in dom.ts builds it. */
export function IconButton({ svg, label, title, className, hidden, disabled, onClick }: { readonly svg: string; readonly label: string; readonly title?: string | undefined; readonly className?: string | undefined; readonly hidden?: boolean | undefined; readonly disabled?: boolean | undefined; readonly onClick: () => void }): ReactNode {
  return <button className={className} title={title} hidden={hidden} disabled={disabled} onClick={onClick} dangerouslySetInnerHTML={{ __html: svg + escapeText(label) }} />;
}
