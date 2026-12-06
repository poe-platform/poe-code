import assert from "node:assert/strict";
import test from "node:test";
import { registerYieldCheckpoint } from "safe-bash-contracts/yield";
import { quotePrintf, RustQuoter } from "./printf-quote.js";

test("bounded quoting rewinds without losing its ANSI decision or retaining output views", () => {
  for (const style of ["single", "double", "key"] as const) {
    const input = Buffer.concat([Buffer.from("$'é".repeat(400)), Buffer.from([255])]);
    const quoter = new RustQuoter(true, style);
    try {
      for (let offset = 0; offset < input.length;) offset += quoter.scan(input.subarray(offset));
      const outputs: Buffer[] = [];
      for (let pass = 0; pass < 2; pass++) {
        quoter.rewind();
        const chunks: Uint8Array[] = [];
        for (let offset = 0; offset < input.length;) {
          const piece = quoter.render(input.subarray(offset));
          assert.ok(piece.read > 0 && piece.read <= 1027);
          chunks.push(piece.bytes);
          offset += piece.read;
        }
        outputs.push(Buffer.concat(chunks));
      }
      assert.deepEqual(outputs[0], outputs[1]);
      assert.equal(outputs[0]!.toString(), "$'" + "$\\'é".repeat(400) + "\\377'");
    } finally { quoter.close(); }
    quoter.close();
    assert.throws(() => quoter.scan(input), /closed/);
    assert.throws(() => quoter.render(input), /closed/);
    assert.throws(() => quoter.rewind(), /closed/);
  }
});

test("double quoting escapes expansion syntax without escaping apostrophes", () => {
  for (const [input, expected] of [["", '""'], ["'\"$`\\é", "\"'\\\"\\$\\`\\\\é\""]] as const) {
    const quoter = new RustQuoter(true, "double");
    try {
      const bytes = Buffer.from(input);
      quoter.scan(bytes);
      assert.equal(Buffer.from(quoter.render(bytes).bytes).toString(), expected);
    } finally { quoter.close(); }
  }
});

test("associative key quoting keeps lexical context across scan and render transfers", () => {
  for (const input of ["safe", "@", "a@b", ",", ...Array.from({length: 8}, (_, i) => "a".repeat(1020 + i) + ":~é")]) {
    const bytes = Buffer.from(input);
    const quoter = new RustQuoter(true, "key");
    try {
      for (let offset = 0; offset < bytes.length;) offset += quoter.scan(bytes.subarray(offset));
      for (let pass = 0; pass < 2; pass++) {
        quoter.rewind();
        const chunks: Uint8Array[] = [];
        for (let offset = 0; offset < bytes.length;) {
          const piece = quoter.render(bytes.subarray(offset));
          chunks.push(piece.bytes);
          offset += piece.read;
        }
        assert.equal(Buffer.concat(chunks).toString(), input === "@" || input.includes(":~") ? `"${input}"` : input);
      }
    } finally { quoter.close(); }
  }
});

test("Wasm quoting preserves UTF-8 units and shell context across transfer boundaries", async () => {
  const signal = new AbortController().signal;
  for (let offset = 1020; offset < 1028; offset++) {
    const prefix = "a".repeat(offset);
    const bytes = Buffer.concat([Buffer.from(prefix + "🦊é"), Buffer.from([255])]);
    assert.equal(Buffer.from(await quotePrintf(bytes, true, signal)).toString(), `$'${prefix}🦊é\\377'`);
    assert.equal(Buffer.from(await quotePrintf(Buffer.from(prefix + ":~é"), true, signal)).toString(), prefix + ":\\~é");
  }
  assert.equal(Buffer.from(await quotePrintf(Buffer.from("é"), false, signal)).toString(), "$'\\303\\251'");
  assert.equal(Buffer.from(await quotePrintf(Buffer.from("a'b"), true, signal, true)).toString(), "'a'\\''b'");
  assert.equal(Buffer.from(await quotePrintf(Buffer.from("'"), true, signal, true)).toString(), "\\'");
  assert.equal(Buffer.from(await quotePrintf(new Uint8Array(), true, signal)).toString(), "''");
  assert.equal(Buffer.from(await quotePrintf(Buffer.from("\u{1faea}"), true, signal)).toString(), "\u{1faea}");
  assert.equal(Buffer.from(await quotePrintf(Buffer.from("\u2028\u2029"), true, signal)).toString(), "$'\\342\\200\\250\\342\\200\\251'");
});

test("Wasm quoting releases its request when cancelled during scanning or rendering", async () => {
  for (const stop of [2, 9]) {
    const controller = new AbortController();
    const reason = new Error("cancel quoting");
    let calls = 0;
    registerYieldCheckpoint(controller.signal, () => { if (++calls === stop) controller.abort(reason); });
    await assert.rejects(quotePrintf(Buffer.from("a".repeat(8192)), true, controller.signal), error => error === reason);
    assert.equal(calls, stop);
    assert.equal(Buffer.from(await quotePrintf(Buffer.from("ok"), true, new AbortController().signal)).toString(), "ok");
  }
});
