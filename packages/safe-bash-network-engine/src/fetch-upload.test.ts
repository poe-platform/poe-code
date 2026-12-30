import assert from "node:assert/strict";
import test from "node:test";
import { createFetchTransport } from "./fetch-transport.js";

for (const method of ["POST", "PUT"]) {
  for (const kind of ["Uint8Array", "Buffer", "immutable"] as const) {
    for (const payload of ["ABCDE", "é\0\r\n", ""]) {
      test(`Fetch ${method} retains ${kind} upload bytes: ${JSON.stringify(payload)}`, async () => {
        const expected = new TextEncoder().encode(payload);
        const buffer = kind === "Buffer" ? Buffer.alloc(1) : new Uint8Array(1);
        let pulled = 0, finalized = 0;
        const body = (async function* () {
          try {
            for (const byte of expected) {
              pulled++;
              buffer[0] = byte;
              yield kind === "immutable" ? Uint8Array.from(buffer) : buffer;
            }
          } finally { buffer[0] = 88; finalized++; }
        })();
        const transport = createFetchTransport({ fetch: async input => {
          const request = input as Request;
          assert.equal(request.method, method);
          assert.equal(pulled, 0);
          const reader = request.body!.getReader();
          const retained: Uint8Array[] = [];
          try {
            while (true) {
              const next = await reader.read();
              if (next.done) break;
              retained.push(next.value);
              assert.equal(pulled, retained.length);
            }
          } finally { reader.releaseLock(); }
          // Fetch may keep earlier chunks until after it advances the producer.
          assert.deepEqual(Buffer.concat(retained), Buffer.from(expected));
          assert.equal(finalized, 1);
          return new Response(null, { status: 204 });
        } });
        const response = await transport({ url: "https://example.test/", method, headers: [], body,
          signal: new AbortController().signal });
        await response.dispose();
        assert.equal(finalized, 1);
      });
    }
  }
}
