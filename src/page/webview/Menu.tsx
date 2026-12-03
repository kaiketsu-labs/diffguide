/**
 * Page menus on Base UI, opened from the page's existing buttons: Menu for choices and actions, SearchMenu for a filtered
 * pick list with the search field keeping focus, and Panel for forms and free content. Base UI places them, closes them on
 * an outside press or Escape, gives focus back to the button and handles arrow keys and ARIA; the page's classes style them.
 */
import { Combobox } from '@base-ui/react/combobox';
import { Menu as BaseMenu } from '@base-ui/react/menu';
import { Popover } from '@base-ui/react/popover';
import { type ReactNode, useRef, useState } from 'react';
import { flushSync } from 'react-dom';
import { type Root, createRoot } from 'react-dom/client';
import { icons } from '../icons.js';
import { icon } from './dom.js';

/** Nodes and text the page builds with its DOM helpers. */
type Content = readonly (Node | string)[];

/** Where a menu opens and what opens it. */
export interface Place {
  /** Id of the button that opens it: it gets `aria-expanded`, takes focus back, and a press on it toggles the menu. */
  readonly trigger: string;
  /** What to line the menu up with; by default the trigger's `.menu-anchor` wrapper, else the trigger. */
  readonly anchor?: Element;
  /** Where the menu's DOM goes; the trigger's parent by default. */
  readonly container?: HTMLElement;
  /** Show the popup in the page's flow inside `container`, pushing content aside, instead of floating next to the anchor. */
  readonly inline?: boolean;
  /** Which edges of menu and anchor line up; `end` by default. */
  readonly align?: 'start' | 'end';
  /** Space between anchor and menu in pixels; 4 by default. */
  readonly gap?: number;
  readonly className?: string;
  readonly id?: string;
  /** Runs once when the menu closes, however it closes; `escaped` when by Escape. */
  readonly onClose?: (escaped: boolean) => void;
}

interface Row {
  /** Shown in a `.text` span after the row's icon. */
  readonly label?: Content;
  /** The row's own children instead of an icon and `label`, for rows laid out otherwise; they include `rowCheck()` where it goes. */
  readonly cells?: Content;
  readonly svg?: string;
  readonly id?: string;
  readonly title?: string;
  readonly className?: string;
  readonly disabled?: boolean;
  /** Draw the row as a `<button>`, for rows styled as buttons. */
  readonly button?: boolean;
}

/** One entry of a Menu, from the top down. */
export type MenuEntry =
  | Row & { readonly kind: 'action'; readonly run: () => void }
  | Row & { readonly kind: 'check'; readonly checked: boolean; readonly change: (on: boolean, shift: boolean) => void; readonly close?: boolean }
  | Row & { readonly kind: 'radio'; readonly checked: boolean; readonly pick: () => void }
  | { readonly kind: 'segments'; readonly label: string; readonly className: string; readonly choices: readonly { readonly label: string; readonly checked: boolean; readonly pick: () => void }[] }
  | { readonly kind: 'button'; readonly label: Content; readonly className: string; readonly wrap: string; readonly disabled: boolean; readonly run: () => void }
  | { readonly kind: 'note'; readonly text: string; readonly className?: string }
  | { readonly kind: 'divider' };

export interface MenuSpec extends Place {
  /** Built again on every redraw, so the menu follows the page's state. */
  readonly entries: () => readonly MenuEntry[];
}

/** One row of a SearchMenu; `key` is its value. */
export interface SearchItem extends Row {
  readonly key: string;
}

export interface SearchMenuSpec extends Place {
  readonly placeholder: string;
  /** Keys picked when it opens. */
  readonly initial?: readonly string[];
  readonly multiple?: boolean;
  /** The rows matching the search text, built again on every redraw. */
  readonly items: (query: string) => readonly SearchItem[];
  /** A line under the rows, such as Loading… or No matches; empty for none. */
  readonly note: (query: string, shown: number) => string;
  /** Picking a row runs this and closes the menu, instead of selecting it. */
  readonly pick?: (key: string) => void;
  /** Runs once when it closes, with the keys picked by then. */
  readonly done?: (picked: readonly string[], escaped: boolean) => void;
}

export interface PanelSpec extends Place {
  /** The panel's content; the page keeps changing it while it is open. */
  readonly node: HTMLElement;
  /** What takes focus when it opens: the first field or button by default, `false` to leave focus on the trigger. */
  readonly focus?: HTMLElement | false;
  /** More buttons that open the panel, so a press on them is not a press outside. */
  readonly others?: readonly HTMLElement[];
}

interface Base {
  readonly key: number;
  readonly trigger: HTMLElement;
  readonly anchor: Element;
  readonly container: HTMLElement;
  readonly inline: boolean;
  readonly align: 'start' | 'end';
  readonly gap: number;
  readonly className: string;
  readonly id: string | undefined;
  readonly onClose: ((escaped: boolean) => void) | undefined;
  readonly others: readonly HTMLElement[];
  /** Stays in the page while closed, as the merge menu does. */
  readonly kept: boolean;
  open: boolean;
  /** Whether closing gives focus back to the trigger. */
  returnFocus: boolean;
  popup: HTMLElement | null;
}
type Surface = Base & (
  | { readonly part: 'menu'; readonly spec: MenuSpec }
  | { readonly part: 'search'; readonly spec: SearchMenuSpec; picked: readonly string[] }
  | { readonly part: 'panel'; readonly spec: PanelSpec }
);

let surfaces: Surface[] = [];
let lastKey = 0;
let root: Root | undefined;

function draw(): void {
  if (!root) {
    const host = document.createElement('div');
    host.hidden = true;
    document.body.append(host);
    root = createRoot(host);
  }
  // Synchronous, so the page can focus and measure what it just opened.
  flushSync(() => { root?.render(surfaces.map((surface) => <Surface key={surface.key} surface={surface} />)); });
}

function base(place: Place, kept = false, others: readonly HTMLElement[] = []): Base {
  const trigger = document.getElementById(place.trigger) as HTMLElement;
  return {
    key: ++lastKey, trigger, anchor: place.anchor ?? trigger.closest('.menu-anchor') ?? trigger, container: place.container ?? trigger.parentElement ?? document.body, inline: place.inline === true,
    align: place.align ?? 'end', gap: place.gap ?? 4, className: place.className ?? '', id: place.id, onClose: place.onClose, others, kept, open: true, returnFocus: false, popup: null,
  };
}

const openOn = (trigger: string): Surface | undefined => surfaces.find((surface) => surface.open && surface.trigger.id === trigger && surface.trigger.isConnected);

/** Whether a menu is open under the button with id `trigger`. */
export function isMenuOpen(trigger: string): boolean {
  return openOn(trigger) !== undefined;
}

/** Whether any menu or panel is open. */
export function anyMenuOpen(): boolean {
  return surfaces.some((surface) => surface.open && surface.trigger.isConnected);
}

/** Open `next`, or close what is open on its trigger instead unless `replace`, as a second press on a menu button does. */
function show(next: Surface, replace: boolean): void {
  const current = openOn(next.trigger.id);
  if (current && !replace) { close(current, false); return; }
  for (const surface of surfaces) if (surface.open && (!surface.kept || surface.trigger === next.trigger) && surface !== next) close(surface, false, false);
  // Base UI skips the `.pop` grow-in for a popup mounted already open, so mount it closed first.
  // Not the search picker: mounted closed, its arrow keys stop marking rows.
  if (!next.kept && next.part !== 'search') {
    next.open = false;
    surfaces.push(next);
    draw();
  } else if (!next.kept) surfaces.push(next);
  next.open = true;
  next.trigger.setAttribute('aria-expanded', 'true');
  draw();
}

function close(surface: Surface, escaped: boolean, returnFocus = escaped || (surface.popup?.contains(document.activeElement) ?? false)): void {
  if (!surface.open) return;
  surface.open = false;
  surface.returnFocus = returnFocus;
  surface.trigger.setAttribute('aria-expanded', 'false');
  surface.onClose?.(escaped);
  if (surface.part === 'search') surface.spec.done?.(surface.picked, escaped);
  draw();
}

/** Base UI asks to close: on Escape, a press outside, a picked item or focus leaving. */
function closeAsked(surface: Surface, open: boolean, reason: string, event: Event | undefined): void {
  if (open) return;
  // A press on the trigger is left to its click, which toggles the menu.
  const target = event?.target;
  if (reason === 'outside-press' && target instanceof Node && [surface.trigger, ...surface.others].some((button) => button.contains(target))) return;
  close(surface, reason === 'escape-key', reason === 'escape-key' || reason === 'item-press' || reason === 'list-navigation');
}

function closed(surface: Surface): void {
  if (surface.open || surface.kept) return;
  surfaces = surfaces.filter((each) => each !== surface);
  draw();
}

/** Close the menu under `trigger`, or every menu but the panels that stay in the page. */
export function closeMenu(trigger?: string): void {
  for (const surface of surfaces) if (trigger === undefined ? !surface.kept : surface.trigger.id === trigger) close(surface, false);
}

/** Draw the open menus again from the page's state, such as after choices arrive. */
export function redrawMenus(): void {
  if (surfaces.some((surface) => surface.open)) draw();
}

/** Open a menu of choices and actions under its trigger, or close it when it is open. */
export function openMenu(spec: MenuSpec, replace = false): void {
  show({ ...base(spec), part: 'menu', spec }, replace);
}

/** Open a search field over a list to pick from, or close it when it is open. */
export function openSearchMenu(spec: SearchMenuSpec, replace = false): void {
  show({ ...base(spec), part: 'search', spec, picked: spec.initial ?? [] }, replace);
}

/** Open a panel holding a form or other content under its trigger, or close it when it is open. */
export function openPanel(spec: PanelSpec, replace = false): void {
  show({ ...base(spec, false, spec.others), part: 'panel', spec }, replace);
}

/** A panel that stays in the page while closed, so the page can fill it at any time; returns its toggle. */
export function keptPanel(spec: PanelSpec): (open?: boolean) => void {
  const surface: Surface = { ...base(spec, true, spec.others), part: 'panel', spec };
  surface.open = false;
  surfaces.push(surface);
  draw();
  return (open = !surface.open) => {
    if (open === surface.open) return;
    if (open) show(surface, true);
    else close(surface, false);
  };
}

/** Puts nodes the page built into an element React leaves empty. */
const fill = (nodes: Content) => (element: HTMLElement | null): void => { element?.replaceChildren(...nodes); };

/** The tick a checked row shows; rows built from `cells` place it themselves. */
export function rowCheck(): Element {
  const mark = icon(icons.check);
  mark.classList.add('check');
  return mark;
}

function rowNodes(row: Row, mark: boolean): Content {
  if (row.cells) return row.cells;
  const text = document.createElement('span');
  text.className = 'text';
  text.append(...row.label ?? []);
  return [...mark ? [rowCheck()] : [], ...row.svg === undefined ? [] : [icon(row.svg)], text];
}

const rowProps = (row: Row, mark: boolean): Record<string, unknown> => ({
  className: ('picker-row ' + (row.className ?? '')).trim(), ref: fill(rowNodes(row, mark)), disabled: row.disabled === true,
  ...row.id === undefined ? {} : { id: row.id }, ...row.title === undefined ? {} : { title: row.title },
  ...row.button === true ? { render: <button type="button" />, nativeButton: true } : {},
});

function menuEntries(entries: readonly MenuEntry[]): ReactNode[] {
  const nodes: ReactNode[] = [];
  for (let at = 0; at < entries.length; at++) {
    const entry = entries[at] as MenuEntry;
    if (entry.kind === 'action') nodes.push(<BaseMenu.Item key={at} {...rowProps(entry, false)} onClick={entry.run} />);
    else if (entry.kind === 'check') {
      nodes.push(<BaseMenu.CheckboxItem key={at} {...rowProps(entry, true)} defaultChecked={entry.checked} closeOnClick={entry.close === true}
        onCheckedChange={(on, details) => { entry.change(on, (details.event as MouseEvent | KeyboardEvent).shiftKey); }} />);
    } else if (entry.kind === 'radio') {
      // Neighbouring radio rows share one group, which knows the picked one.
      const group: (MenuEntry & { kind: 'radio' })[] = [];
      for (let next = entries[at]; next?.kind === 'radio'; next = entries[++at]) group.push(next);
      at--;
      nodes.push(<BaseMenu.RadioGroup key={at} defaultValue={group.findIndex((radio) => radio.checked)}>
        {group.map((radio, index) => <BaseMenu.RadioItem key={index} value={index} {...rowProps(radio, true)} closeOnClick onClick={radio.pick} />)}
      </BaseMenu.RadioGroup>);
    } else if (entry.kind === 'segments') {
      nodes.push(<BaseMenu.RadioGroup key={at} className={entry.className} aria-label={entry.label} defaultValue={entry.choices.findIndex((choice) => choice.checked)}>
        {entry.choices.map((choice, index) => <BaseMenu.RadioItem key={index} value={index} render={<button type="button" />} nativeButton onClick={choice.pick}>{choice.label}</BaseMenu.RadioItem>)}
      </BaseMenu.RadioGroup>);
    } else if (entry.kind === 'button') {
      nodes.push(<div key={at} className={entry.wrap}>
        <BaseMenu.Item className={entry.className} render={<button type="button" />} nativeButton disabled={entry.disabled} ref={fill(entry.label)} onClick={entry.run} />
      </div>);
    } else if (entry.kind === 'note') nodes.push(<div key={at} className={'muted ' + (entry.className ?? 'picker-note')}>{entry.text}</div>);
    else nodes.push(<BaseMenu.Separator key={at} className="menu-divider" />);
  }
  return nodes;
}

const popupClass = (surface: Surface): string => ('picker toolbar-menu pop ' + surface.className).trim();
const finalFocus = (surface: Surface) => (): HTMLElement | false => surface.returnFocus && surface.trigger.isConnected ? surface.trigger : false;
const keepPopup = (surface: Surface) => (node: HTMLElement | null): void => { if (node) surface.popup = node; };

function Surface({ surface }: { readonly surface: Surface }): ReactNode {
  const shared = { open: surface.open, onOpenChange: (open: boolean, details: { reason: string; event?: Event }) => { closeAsked(surface, open, details.reason, details.event); }, onOpenChangeComplete: (open: boolean) => { if (!open) closed(surface); } };
  const position = { className: surface.inline ? 'menu-pos inline' : 'menu-pos', anchor: surface.anchor, side: 'bottom' as const, align: surface.align, sideOffset: surface.gap };
  if (surface.part === 'menu') {
    return <BaseMenu.Root {...shared} modal={false}>
      <BaseMenu.Portal container={surface.container} className="menu-portal">
        <BaseMenu.Positioner {...position}>
          <BaseMenu.Popup className={popupClass(surface)} {...surface.id === undefined ? {} : { id: surface.id }} finalFocus={finalFocus(surface)} ref={keepPopup(surface)}>
            <div className="picker-list">{menuEntries(surface.spec.entries())}</div>
          </BaseMenu.Popup>
        </BaseMenu.Positioner>
      </BaseMenu.Portal>
    </BaseMenu.Root>;
  }
  if (surface.part === 'search') return <SearchMenu surface={surface} shared={shared} position={position} />;
  const { node, focus } = surface.spec;
  return <Popover.Root {...shared} modal={false}>
    <Popover.Portal container={surface.container} className="menu-portal" keepMounted={surface.kept}>
      <Popover.Positioner {...position}>
        <Popover.Popup className="pop" initialFocus={focus === undefined ? true : focus === false ? false : { current: focus }} finalFocus={finalFocus(surface)}
          ref={(popup: HTMLElement | null) => { keepPopup(surface)(popup); if (popup && node.parentElement !== popup) { node.hidden = false; popup.append(node); } }} />
      </Popover.Positioner>
    </Popover.Portal>
  </Popover.Root>;
}

type Shared = { open: boolean; onOpenChange: (open: boolean, details: { reason: string; event?: Event }) => void; onOpenChangeComplete: (open: boolean) => void };
type Position = { className: string; anchor: Element; side: 'bottom'; align: 'start' | 'end'; sideOffset: number };

function SearchMenu({ surface, shared, position }: { readonly surface: Surface & { part: 'search' }; readonly shared: Shared; readonly position: Position }): ReactNode {
  const { spec } = surface;
  const [query, setQuery] = useState('');
  const [picked, setPicked] = useState<readonly string[]>(surface.picked);
  const search = useRef<HTMLInputElement>(null);
  const items = spec.items(query);
  const note = spec.note(query, items.length);
  const choose = (next: readonly string[]): void => { surface.picked = next; setPicked(next); };
  const pickOne = (next: string | null): void => {
    if (next !== null && spec.pick) { const { pick } = spec; close(surface, false, true); pick(next); } else choose(next === null ? [] : [next]);
  };
  const props = { ...shared, items: items.map((item) => item.key), filter: null, inputValue: query, onInputValueChange: setQuery, highlightItemOnHover: false };
  const popup = <Combobox.Portal container={surface.container} className="menu-portal">
      <Combobox.Positioner {...position}>
        <Combobox.Popup className={('picker pop ' + surface.className).trim()} {...surface.id === undefined ? {} : { id: surface.id }} initialFocus={search} finalFocus={finalFocus(surface)} ref={keepPopup(surface)}>
          <Combobox.Input ref={search} type="text" placeholder={spec.placeholder} aria-label={spec.placeholder} />
          <Combobox.List className="picker-list">
            {items.map((item, index) => <Combobox.Item key={item.key} value={item.key} index={index} {...rowProps(item, true)}
              // A single pick can be taken back, as a checkbox would be.
              onClick={() => { if (spec.multiple !== true && !spec.pick && picked[0] === item.key) choose([]); }} />)}
            {note ? <div className="muted picker-note">{note}</div> : null}
          </Combobox.List>
        </Combobox.Popup>
      </Combobox.Positioner>
    </Combobox.Portal>;
  return spec.multiple === true
    ? <Combobox.Root {...props} multiple value={[...picked]} onValueChange={(next: string[]) => { choose(next); }}>{popup}</Combobox.Root>
    : <Combobox.Root {...props} value={picked[0] ?? null} onValueChange={pickOne}>{popup}</Combobox.Root>;
}
