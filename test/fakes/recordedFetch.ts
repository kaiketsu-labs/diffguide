import { readFileSync, writeFileSync } from 'node:fs';

interface Exchange { readonly key: string; readonly status: number; readonly headers: Readonly<Record<string, string>>; readonly body: string }

/** Swap private values for placeholders, in requests and responses alike, so recordings can live in a public repository. */
export type Scrub = (text: string) => string;

const keptHeaders = ['content-type', 'etag', 'x-next-page'];

function keyOf(input: string | URL | Request, init: RequestInit | undefined): string {
  const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
  return `${init?.method ?? 'GET'} ${url} ${typeof init?.body === 'string' ? init.body : ''}${new Headers(init?.headers).has('If-None-Match') ? ' [conditional]' : ''}`;
}

/** Call the real API through `fetch` and keep every exchange, scrubbed, for `save`; waits `settleMs` after each write, since hosts may answer the next read from a lagging replica. */
export function recordingFetch(scrub: Scrub, settleMs = 0): { readonly fetch: typeof fetch; save(file: string, meta: unknown): void } {
  const real = globalThis.fetch;
  const exchanges: Exchange[] = [];
  return {
    fetch: async (input, init) => {
      const response = await real(input, init);
      const sent = typeof init?.body === 'string' ? init.body : '';
      if ((init?.method ?? 'GET') !== 'GET' && !sent.startsWith('{"query":"query')) await new Promise((resolve) => setTimeout(resolve, settleMs));
      const body = await response.text();
      const headers: Record<string, string> = {};
      for (const name of keptHeaders) {
        const value = response.headers.get(name);
        if (value !== null) headers[name] = scrub(value);
      }
      exchanges.push({ key: scrub(keyOf(input, init)), status: response.status, headers, body: scrub(body) });
      return new Response(response.status === 204 || response.status === 304 ? null : body, { status: response.status, headers: response.headers });
    },
    save(file, meta) {
      writeFileSync(file, `${JSON.stringify({ meta, exchanges }, null, 1)}\n`);
    },
  };
}

/** Answer each request with the next recorded response for the same request; fails on a request the recording lacks. */
export function replayingFetch(file: string): { readonly fetch: typeof fetch; readonly meta: unknown; unused(): number } {
  const { meta, exchanges } = JSON.parse(readFileSync(file, 'utf8')) as { meta: unknown; exchanges: Exchange[] };
  const queues = new Map<string, Exchange[]>();
  for (const exchange of exchanges) queues.set(exchange.key, [...queues.get(exchange.key) ?? [], exchange]);
  return {
    meta,
    fetch: async (input, init) => {
      const key = keyOf(input, init);
      const next = queues.get(key)?.shift();
      if (next === undefined) throw new Error(`No recorded response for ${key.slice(0, 300)}`);
      return new Response(next.status === 204 || next.status === 304 ? null : next.body, { status: next.status, headers: next.headers });
    },
    unused: () => [...queues.values()].reduce((sum, queue) => sum + queue.length, 0),
  };
}
