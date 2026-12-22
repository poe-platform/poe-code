import assert from "node:assert/strict";
import test from "node:test";
import { run } from "./helpers.js";

test("writes BMP scalars without temporary encoded arrays", async t => {
  const set = Uint8Array.prototype.set;
  let encodedArrays = 0;
  t.mock.method(Uint8Array.prototype, "set", function (this: Uint8Array, source: ArrayLike<number>, offset?: number) {
    if (this.length === 32_768 && Array.isArray(source)) encodedArrays++;
    return set.call(this, source, offset);
  });
  const result = await run(["-f", "UTF-8", "-t", "UTF-16LE"], Buffer.from("Aé東京\0"));
  assert.deepEqual(result, { exitCode: 0, stdoutHex: "4100e9007167ac4e0000", stderrHex: "" });
  assert.equal(encodedArrays, 0);
});

for (const [encoding, bom, bmp, pair] of [
  ["UTF-16", "fffe", "4100e9007167ac4e0000", "3dd800de"],
  ["UTF-16LE", "", "4100e9007167ac4e0000", "3dd800de"],
  ["UTF-16BE", "", "004100e967714eac0000", "d83dde00"],
] as const) {
  const args = ["-f", "UTF-8", "-t", encoding];
  test(`${encoding} keeps byte order and emits its BOM once across input chunks`, async () => {
    const input = Buffer.from("Aé東京\0😀");
    const result = await run(args, undefined, {}, {
      stdin: { async *[Symbol.asyncIterator]() {
        for (const byte of input) yield Uint8Array.of(byte);
      } },
    });
    assert.deepEqual(result, { exitCode: 0, stdoutHex: bom + bmp + pair, stderrHex: "" });
    assert.deepEqual(await run(args), { exitCode: 0, stdoutHex: "", stderrHex: "" });
  });

  test(`${encoding} flushes before a surrogate pair that does not fit`, async () => {
    const count = 16_383 - bom.length / 4;
    const writes: Uint8Array[] = [];
    const result = await run(args, Buffer.from("A".repeat(count) + "😀é"), {}, {
      stdout: { async write(bytes) { writes.push(bytes); } },
    });
    assert.equal(result.exitCode, 0);
    assert.equal(result.stderrHex, "");
    assert.deepEqual(writes.map(bytes => bytes.length), [32_766, 6]);
    assert.equal(Buffer.from(writes[0]!).toString("hex"), bom + bmp.slice(0, 4).repeat(count));
    assert.equal(Buffer.from(writes[1]!).toString("hex"), pair + bmp.slice(4, 8));
  });

  test(`${encoding} admits exact output quotas and rejects one byte less`, async () => {
    const input = Buffer.from("Aé東京\0😀");
    const stdoutHex = bom + bmp + pair;
    assert.deepEqual(await run(args, input, { limits: { maxOutputBytes: stdoutHex.length / 2 } }), {
      exitCode: 0, stdoutHex, stderrHex: "",
    });
    const limited = await run(args, input, { limits: { maxOutputBytes: stdoutHex.length / 2 - 1 } });
    assert.equal(limited.exitCode, 1);
    assert.equal(limited.stdoutHex, "");
    assert.equal(Buffer.from(limited.stderrHex, "hex").toString(), "iconv: output bytes limit exceeded\n");
    const workLimited = await run(args, input, { limits: { maxWork: 128 } });
    assert.equal(workLimited.exitCode, 1);
    assert.equal(workLimited.stdoutHex, "");
    assert.equal(Buffer.from(workLimited.stderrHex, "hex").toString(), "iconv: work limit exceeded\n");
  });
}
