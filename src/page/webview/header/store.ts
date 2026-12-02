/** What redraws the header: the page's state is mutable, so a change that should show says so here. */
import { flushSync } from 'react-dom';

const listeners = new Set<() => void>();
let version = 0;

export const subscribeHeader = (listener: () => void): (() => void) => { listeners.add(listener); return () => { listeners.delete(listener); }; };
export const headerVersion = (): number => version;

/** Draw the header again from the page's state at once, so the page can focus and measure what it drew. */
export function notifyHeader(): void {
  version++;
  flushSync(() => { for (const listener of listeners) listener(); });
}
