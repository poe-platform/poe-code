import assert from "node:assert/strict";
import { test } from "node:test";
import { inspectJpeg } from "./jpeg.js";
import { Resources, ResourceLimitError } from "./resources.js";

const signal = new AbortController().signal;

function jpeg(marker: number, payload: Uint8Array): Uint8Array {
  const size = payload.length + 2;
  return new Uint8Array([255, 216, 255, marker, size >>> 8, size & 255, ...payload, 255, 217]);
}

function aliasedExif(count: number, unicode: boolean, little: boolean): Uint8Array {
  const start = 14 + count * 12;
  const payload = unicode ? new Uint8Array(136) : new Uint8Array(128).fill(65);
  if (unicode) {
    payload.set([85, 78, 73, 67, 79, 68, 69, 0]);
    const view = new DataView(payload.buffer);
    for (let i = 8; i < payload.length; i += 2) view.setUint16(i, 0x4e16, little);
  }
  const tiff = new Uint8Array(start + payload.length), view = new DataView(tiff.buffer);
  tiff.set(little ? [73, 73, 42, 0] : [77, 77, 0, 42]);
  view.setUint32(4, 8, little);
  view.setUint16(8, count, little);
  for (let i = 0; i < count; i++) {
    const entry = 10 + i * 12;
    view.setUint16(entry, unicode ? 0x9286 : 0x013b, little);
    view.setUint16(entry + 2, unicode ? 7 : 2, little);
    view.setUint32(entry + 4, payload.length, little);
    view.setUint32(entry + 8, start, little);
  }
  tiff.set(payload, start);
  return jpeg(225, new Uint8Array([69, 120, 105, 102, 0, 0, ...tiff]));
}

for (const [name, unicode, little] of [["Artist", false, true], ["UserComment LE", true, true], ["UserComment BE", true, false]] as const) {
  for (const [kind, limit] of [["decoded", "maxDecodedBytes"], ["retained", "maxRetainedBytes"], ["work", "maxWork"]] as const) {
    test(`${name} admits ${kind} before decoding aliased values`, t => {
      const input = aliasedExif(8, unicode, little);
      const budget = kind === "decoded" ? 28 : kind === "retained" ? input.length * 4 + 1000 : input.length * 8 + 128;
      const decode = t.mock.method(TextDecoder.prototype, "decode");
      assert.throws(() => inspectJpeg(input, { signal, [limit]: budget }),
        error => error instanceof ResourceLimitError && error.message.includes(kind));
      assert.equal(decode.mock.callCount(), 0);
    });
  }

  test(`${name} charges each expansion of 1, 2 and 8 aliased entries`, t => {
    const decode = t.mock.method(TextDecoder.prototype, "decode");
    let previousWork = 0, previousRetained = 0, previousCount = 0;
    for (const count of [1, 2, 8]) {
      const input = aliasedExif(count, unicode, little), resources = new Resources({ signal });
      decode.mock.resetCalls();
      const tags = inspectJpeg(input, resources).tags.filter(tag => tag.name === (unicode ? "UserComment" : "Artist"));
      const value = (unicode ? "世" : "A").repeat(unicode ? 64 : 128);
      assert.deepEqual(tags.map(tag => tag.value), Array<string>(count).fill(value));
      assert.equal(decode.mock.calls.filter(call => call.result === value).length, count);
      const work = resources.usage.work - input.length * 8;
      const retained = resources.usage.retained - input.length * 4;
      assert.ok(work - previousWork >= (count - previousCount) * 128);
      assert.ok(retained - previousRetained >= (count - previousCount) * value.length * 2);
      previousWork = work; previousRetained = retained; previousCount = count;
    }
  });

  test(`${name} rejects malformed offsets without decoding`, t => {
    const input = aliasedExif(1, unicode, little);
    new DataView(input.buffer).setUint32(12 + 18, 0xffffffff, little);
    const decode = t.mock.method(TextDecoder.prototype, "decode");
    assert.throws(() => inspectJpeg(input, { signal }), /Truncated EXIF value/);
    assert.equal(decode.mock.callCount(), 0);
  });
}

for (const [kind, limit] of [["decoded", "maxDecodedBytes"], ["retained", "maxRetainedBytes"], ["work", "maxWork"]] as const) {
  test(`JPEG COM admits ${kind} before decoding`, t => {
    const input = jpeg(254, new Uint8Array(128).fill(65));
    const budget = kind === "decoded" ? 28
      : kind === "retained" ? input.length * 4 + 128 + 624 : input.length * 8;
    const decode = t.mock.method(TextDecoder.prototype, "decode");
    const resources = new Resources({ signal, [limit]: budget });
    assert.throws(() => inspectJpeg(input, resources),
    error => error instanceof ResourceLimitError && error.message.includes(kind));
    assert.equal(decode.mock.callCount(), 0);
  });
}

test("JPEG COM preserves UTF-8 values and admits replacement characters", () => {
  for (const [payload, expected] of [[new TextEncoder().encode("hello 世界"), "hello 世界"], [new Uint8Array([255, 255]), "��"]] as const) {
    const input = jpeg(254, payload), resources = new Resources({ signal });
    assert.equal(inspectJpeg(input, resources).tags.find(tag => tag.name === "Comment")?.value, expected);
    assert.ok(resources.usage.decoded >= 28 + expected.length * 2);
  }
});
