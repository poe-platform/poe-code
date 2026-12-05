import assert from "node:assert/strict";
import {test} from "node:test";
import {deflateRawSync, deflateSync, gzipSync} from "node:zlib";
import {RustInflater} from "./inflate.js";

for (const [bits, encode] of [[-15, deflateRawSync], [15, deflateSync], [31, gzipSync], [47, gzipSync]] as const) {
  for (const [inputSize, outputSize] of [[1, 7], [257, 17], [65536, 65536]] as const) {
    test(`inflates ${bits} framing through ${inputSize}/${outputSize} byte windows`, () => {
      const plain = Uint8Array.from({length: 65537}, (_, i) => (i * 17 + Math.floor(i / 7)) % 251);
      const encoded = encode(plain);
      const input = Buffer.concat([encoded, Buffer.from("unread suffix")]);
      const inflater = new RustInflater(bits);
      const output = new Uint8Array(outputSize);
      const chunks: Uint8Array[] = [];
      let consumed = 0;
      try {
        for (let calls = 0;; calls++) {
          assert(calls < plain.length + input.length);
          const step = inflater.push(input.subarray(consumed, consumed + inputSize!), output);
          consumed += step.read;
          chunks.push(output.slice(0, step.written));
          assert(step.read <= inputSize! && step.written <= outputSize!);
          if (step.status === 1) break;
          assert.equal(step.status, 0, step.message);
          assert(step.read || step.written);
        }
        assert.equal(consumed, encoded.length);
        assert.deepEqual(Buffer.concat(chunks), Buffer.from(plain));
        assert.equal(inflater.gzip, bits === 31 || bits === 47);
      } finally { inflater.close(); }
    });
  }
}

test("resets gzip and automatic framing without changing their accepted wrappers", () => {
  for (const bits of [31, 47] as const) {
    const inflater = new RustInflater(bits);
    const output = new Uint8Array(16);
    try {
      for (const encoded of [gzipSync("first"), gzipSync("second"), deflateSync("last")]) {
        inflater.reset();
        const step = inflater.push(encoded, output);
        assert.equal(step.status, bits === 31 && encoded[0] !== 31 ? -3 : 1);
        if (step.status === 1) assert.equal(step.read, encoded.length);
      }
    } finally { inflater.close(); }
  }
});

test("preserves decoded bytes and the exact checksum error from a damaged gzip trailer", () => {
  const encoded = gzipSync("payload");
  encoded[encoded.length - 8]! ^= 1;
  const inflater = new RustInflater(31);
  const output = new Uint8Array(32);
  try {
    const step = inflater.push(encoded, output);
    assert.equal(step.status, -3);
    assert.equal(step.message, "incorrect data check");
    assert.equal(Buffer.from(output.subarray(0, step.written)).toString(), "payload");
  } finally { inflater.close(); }
});

test("caps transfers, keeps caller buffers owned, and releases sessions explicitly", () => {
  const plain = Uint8Array.from({length: 70000}, (_, i) => i & 255);
  const encoded = deflateSync(plain, {level: 0});
  const inflater = new RustInflater(15);
  const output = new Uint8Array(70000).fill(255);
  const step = inflater.push(encoded, output);
  assert(step.read <= 65536 && step.written <= 65536);
  assert.equal(output[65536], 255);
  const retained = output.slice();
  inflater.reset();
  inflater.push(deflateSync("other"), new Uint8Array(32));
  assert.deepEqual(output, retained);
  inflater.close();
  inflater.close();
  assert.throws(() => inflater.push(encoded, output), /closed/);
  assert.throws(() => inflater.reset(), /closed/);
});
