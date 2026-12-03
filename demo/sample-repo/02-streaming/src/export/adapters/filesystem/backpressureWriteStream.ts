import { once } from 'node:events';
import type { Writable } from 'node:stream';

/** Write each chunk to `output`, waiting for `drain` whenever its buffer is full. */
export async function writeWithBackpressure(output: Writable, chunks: Iterable<string>): Promise<number> {
  let written = 0;
  for (const chunk of chunks) {
    if (!output.write(chunk)) await once(output, 'drain');
    written += 1;
  }
  return written;
}
