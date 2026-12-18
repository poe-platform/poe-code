import assert from "node:assert/strict";
import test from "node:test";
import { streamElevenLabs } from "./elevenlabs-stream.js";
import type { HttpRequest, HttpResponse } from "safe-bash-contracts/http";

for (const status of [NaN, Infinity, 200.5, 199, 300, 401, 500]) {
  test(`ElevenLabs rejects HTTP ${status} before acquiring the body and disposes once`, async () => {
    let acquired = 0;
    let reads = 0;
    let disposed = 0;
    const response: HttpResponse = {
      status, statusText: "Invalid", headers: [],
      get body() {
        acquired++;
        return (async function* () { reads++; yield Uint8Array.of(1); })();
      },
      async dispose() { disposed++; },
    };
    const request: HttpRequest = {
      url: "https://example.invalid/audio", method: "POST", headers: [],
      signal: new AbortController().signal,
    };
    // A zero output budget must not obscure the invalid status with a byte-limit error.
    const stream = streamElevenLabs(async () => response, request, 0);
    await assert.rejects(stream.next(), {
      name: "Error", message: `ElevenLabs HTTP ${status}: Invalid`,
    });
    assert.equal(acquired, 0);
    assert.equal(reads, 0);
    assert.equal(disposed, 1);
  });
}

for (const status of [200, 299]) {
  test(`ElevenLabs accepts integer HTTP ${status} and disposes after streaming`, async () => {
    let disposed = 0;
    const response: HttpResponse = {
      status, statusText: "OK", headers: [],
      body: (async function* () { yield Uint8Array.of(1); })(),
      async dispose() { disposed++; },
    };
    const request: HttpRequest = {
      url: "https://example.invalid/audio", method: "POST", headers: [],
      signal: new AbortController().signal,
    };
    const chunks: Uint8Array[] = [];
    for await (const chunk of streamElevenLabs(async () => response, request, 1)) chunks.push(chunk);
    assert.deepEqual(chunks, [Uint8Array.of(1)]);
    assert.equal(disposed, 1);
  });
}
