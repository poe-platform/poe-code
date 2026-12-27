import { expect, it } from 'vitest';
import { streamJson } from './retained-output.js';

for (const size of [1, 17]) for (const value of ['alpha', '\ufeffalpha', 'a\ufefflpha', '\ufeff\ufeffalpha', '雪😀', '\ufeff', '', '\ufeff"\\\n']) {
  it(`preserves streamed JSON strings ${JSON.stringify(value)} in ${size}-byte chunks`, async () => {
    async function* source() {
      const bytes = new TextEncoder().encode(value);
      for (let offset = 0; offset < bytes.length; offset += size) yield bytes.subarray(offset, offset + size);
    }
    const chunks: Uint8Array[] = [];
    for await (const bytes of streamJson({ text: source, paragraphs: [{ inline: source }] })) chunks.push(bytes);
    expect(JSON.parse(Buffer.concat(chunks).toString('utf8'))).toEqual({ text: value, paragraphs: [{ inline: value }] });
  });
}
