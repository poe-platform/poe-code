import assert from "node:assert/strict";
import test from "node:test";
import { deflateRawSync, deflateSync } from "node:zlib";
import { RustInflater } from "safe-bash-byte-codec-engine";
import { inspectPdf } from "./pdf.js";
import { ResourceLimitError, Resources } from "./resources.js";

const xml = '<rdf:RDF xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#"><rdf:Description xmlns:pdf="http://ns.adobe.com/pdf/1.3/" pdf:Producer="Bounded metadata"/></rdf:RDF>';

function fragment(streams: readonly Uint8Array[]): Uint8Array {
  return Buffer.concat([Buffer.from("%PDF-1.7\n"), ...streams.flatMap((bytes, index) => [
    Buffer.from(`${index + 1} 0 obj << /Filter /FlateDecode >> stream\n`), bytes,
    Buffer.from("\nendstream\nendobj\n"),
  ]), Buffer.from("%%EOF")]);
}

for (const [format, compress] of [["raw", deflateRawSync], ["zlib", deflateSync]] as const) {
  for (const [kind, text] of [["XML", xml], ["whitespace", " ".repeat(4096)], ["non-XML", "data".repeat(1024)]] as const) {
    test(`${format} ${kind} fragment expansion obeys remaining decoded quota`, () => {
      const input = fragment([compress(text)]);
      const resources = new Resources({ signal: new AbortController().signal, maxDecodedBytes: input.length + 256 });
      assert.throws(() => inspectPdf(input, resources), ResourceLimitError);
      assert.equal(resources.usage.decoded, resources.limits.maxDecodedBytes);
    });
  }

  test(`${format} fragment quotas accumulate across streams`, () => {
    const input = fragment([compress(" ".repeat(100)), compress(" ".repeat(100))]);
    const resources = new Resources({ signal: new AbortController().signal, maxDecodedBytes: input.length + 256 + 150 });
    assert.throws(() => inspectPdf(input, resources), ResourceLimitError);
    assert.equal(resources.usage.decoded, resources.limits.maxDecodedBytes);
  });

  test(`${format} expansion charges work even without XML`, () => {
    const input = fragment([compress(" ".repeat(8192))]);
    const resources = new Resources({ signal: new AbortController().signal, maxWork: input.length * 4 + 256 + 4096 });
    assert.throws(() => inspectPdf(input, resources), /work budget exceeded/);
    assert.ok(resources.usage.work <= resources.limits.maxWork);
  });

  test(`${format} fragment accepts an exact decoded budget and reads XMP`, () => {
    const input = fragment([compress(" ".repeat(100))]);
    const resources = new Resources({ signal: new AbortController().signal, maxDecodedBytes: input.length + 256 + 100 });
    inspectPdf(input, resources);
    assert.equal(resources.usage.decoded, resources.limits.maxDecodedBytes);
    const result = inspectPdf(fragment([compress(xml)]), new Resources({ signal: new AbortController().signal }));
    assert.equal(result.tags.find(tag => tag.name === "Producer")?.value, "Bounded metadata");
  });

  test(`${format} malformed optional metadata is omitted`, () => {
    const data = compress(xml, { level: 0 });
    data[format === "raw" ? 3 : 5]! ^= 1;
    const result = inspectPdf(fragment([data]), new Resources({ signal: new AbortController().signal }));
    assert.equal(result.tags.find(tag => tag.name === "Producer"), undefined);
  });
}

test("fragment decoding observes cancellation between expansion steps", () => {
  const input = fragment([deflateSync(" ".repeat(16384))]);
  const controller = new AbortController();
  const reason = new Error("cancel fragment expansion");
  const resources = new Resources({ signal: controller.signal });
  const admit = resources.admit.bind(resources);
  resources.admit = (kind, amount) => {
    if (kind === "decoded" && resources.usage.decoded > input.length + 256) controller.abort(reason);
    admit(kind, amount);
  };
  assert.throws(() => inspectPdf(input, resources), error => error === reason);
  assert.ok(resources.usage.decoded <= input.length + 256 + 4096);
});

test("fragment decoder storage is admitted before expansion", () => {
  const input = fragment([deflateRawSync(" ".repeat(4096))]);
  assert.throws(() => inspectPdf(input, new Resources({ signal: new AbortController().signal, maxRetainedBytes: 2048 })), /retained budget exceeded/);
});

for (const [format, compress] of [["raw", deflateRawSync], ["zlib", deflateSync]] as const) {
  test(`${format} output is admitted before inflation and failure closes without retry`, t => {
    const input = fragment([compress(" ".repeat(16384))]);
    const resources = new Resources({ signal: new AbortController().signal, maxDecodedBytes: input.length + 256 + 4096 });
    const push = RustInflater.prototype.push;
    let expanded = 0;
    const calls = t.mock.method(RustInflater.prototype, "push", function (this: RustInflater, bytes: Uint8Array, output: Uint8Array) {
      assert.ok(bytes.length <= 4096);
      assert.ok(output.length <= 4096);
      assert.equal(resources.usage.decoded, input.length + 256 + expanded + output.length);
      const step = push.call(this, bytes, output);
      expanded += step.written;
      return step;
    });
    const close = t.mock.method(RustInflater.prototype, "close");
    assert.throws(() => inspectPdf(input, resources), ResourceLimitError);
    assert.equal(expanded, 4096);
    assert.equal(calls.mock.callCount(), 2);
    assert.equal(close.mock.callCount(), 1);
  });
}

test("truncated streams and invalid zlib checksums remain optional metadata", () => {
  const wrapped = deflateSync(xml);
  wrapped[wrapped.length - 1]! ^= 1;
  for (const bytes of [wrapped, deflateRawSync(xml).subarray(0, 8), deflateSync(xml).subarray(0, 8)]) {
    const result = inspectPdf(fragment([bytes]), new Resources({ signal: new AbortController().signal }));
    assert.equal(result.tags.find(tag => tag.name === "Producer"), undefined);
  }
});

test("a raw stored block resembling a zlib header retains fallback metadata", () => {
  const bytes = Buffer.concat([
    Buffer.from([0x78, 0xda, 0, 0x25, 0xff]), Buffer.from(xml.padEnd(218, " ")),
    Buffer.from([1, 0, 0, 0xff, 0xff]),
  ]);
  const result = inspectPdf(fragment([bytes]), new Resources({ signal: new AbortController().signal }));
  assert.equal(result.tags.find(tag => tag.name === "Producer")?.value, "Bounded metadata");
});
