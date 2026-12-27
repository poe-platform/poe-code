import assert from "node:assert/strict";
import test from "node:test";
import { ZipStateMap } from "./state.js";
import type { ZipMetadataFactory } from "safe-bash-zip-engine/zip-format";

test("ZIP small metadata records fill the byte window before creating merge runs", async () => {
  let created = 0, live = 0;
  const factory: ZipMetadataFactory = async () => {
    created++; live++;
    const chunks: Uint8Array[] = [];
    let closed = false;
    return {
      async append(bytes) { chunks.push(bytes.slice()); },
      async finish() {
        const data = new Uint8Array(chunks.reduce((size, bytes) => size + bytes.length, 0));
        let offset = 0;
        for (const bytes of chunks) { data.set(bytes, offset); offset += bytes.length; }
        chunks.length = 0;
        return { size: data.length, async read(offset, length) { return data.slice(offset, offset + length); } };
      },
      async close() { if (!closed) { closed = true; live--; chunks.length = 0; } },
    };
  };
  const map = new ZipStateMap<number | Uint8Array>(factory, new AbortController().signal);
  const expected = new Map<string, number | Uint8Array>();
  try {
    for (let index = 0; index < 256; index++) {
      const key = String(index * 31 % 256).padStart(4, "0");
      await map.set(key, index); expected.set(key, index);
    }
    assert.equal(created, 0, "small records must not repeatedly spill and merge before filling the byte window");
    const large = new Uint8Array(128 * 1024).fill(17);
    await map.set("0000", large); expected.set("0000", large);
    assert.ok(created > 0, "byte pressure must retain its existing spill bound");
    const entries = [];
    for await (const entry of map.entries()) entries.push(entry);
    assert.deepEqual(entries, [...expected]);
    assert.equal(map.size, expected.size);
  } finally { await map.close(); }
  assert.equal(live, 0);
});
