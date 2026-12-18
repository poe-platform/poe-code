import assert from "node:assert/strict";
import { test } from "node:test";
import { toByteSource } from "safe-bash-contracts";
import { run } from "./helpers.js";
import { Budget } from "./internal.js";

// Recorded glibc 2.31 aliases for the existing codecs; no native process needed.
const cases = [
  { canonical: "ISO-8859-1", aliases: ["CP819", "ISO_8859-1", "L1", "CSISOLATIN1"], hex: "e9", utf8: "c3a9" },
  { canonical: "SHIFT_JIS", aliases: ["MS_KANJI"], hex: "82a0", utf8: "e38182" },
  { canonical: "EUC-JP", aliases: ["UJIS"], hex: "a4a2", utf8: "e38182" },
];

for (const { canonical, aliases, hex, utf8 } of cases) {
  test(`${canonical} aliases convert both ways with canonical work and output limits`, async t => {
    const charge = t.mock.method(Budget.prototype, "charge");
    for (const direction of ["decode", "encode"]) {
      const input = Buffer.from(direction === "decode" ? hex : utf8, "hex");
      const stdoutHex = direction === "decode" ? utf8 : hex;
      const maxOutputBytes = stdoutHex.length / 2;
      let canonicalWork: number | undefined;
      for (const name of [canonical, ...aliases.flatMap(alias => [alias, alias.toLowerCase()])]) {
        const args = direction === "decode" ? ["-f", name, "-t", "UTF-8"] : ["-f", "UTF-8", "-t", name];
        let admissionEnd = 0;
        const result = await run(args, input, { limits: { maxOutputBytes } }, {
          get stdin() { admissionEnd = charge.mock.callCount(); return toByteSource(input); },
        });
        assert.deepEqual(result, { exitCode: 0, stdoutHex, stderrHex: "" }, `${name} ${direction}`);
        const conversionWork = charge.mock.calls.slice(admissionEnd).reduce((total, call) => total + (call.arguments[0] ?? 1), 0);
        canonicalWork ??= conversionWork;
        assert.equal(conversionWork, canonicalWork, `${name} conversion work`);
        // Repeat the character so even single-byte targets can exceed a positive cap.
        const limited = await run(args, Buffer.concat([input, input]), { limits: { maxOutputBytes } });
        assert.equal(limited.exitCode, 1, name);
        assert.ok(Buffer.from(limited.stderrHex, "hex").toString().includes("output bytes limit exceeded"), name);
        assert.ok(limited.stdoutHex.length / 2 <= maxOutputBytes, name);
      }
    }
  });
}

test("--list advertises the canonical names and all supported aliases", async () => {
  const result = await run(["--list"]);
  assert.equal(result.exitCode, 0);
  assert.equal(result.stderrHex, "");
  const names = Buffer.from(result.stdoutHex, "hex").toString().split("\n");
  for (const { canonical, aliases } of cases) {
    for (const name of [canonical, ...aliases]) assert.ok(names.includes(`${name}//`), name);
  }
});

test("alias arguments retain admission limits before acquiring stdin", async () => {
  let acquired = 0;
  const overrides = { get stdin(): never { acquired++; throw new Error("unexpected stdin acquisition"); } };
  for (const { aliases } of cases) {
    for (const alias of aliases) {
      for (const flag of ["-f", "-t"]) {
        for (const limits of [{ maxArguments: 1 }, { maxArgumentBytes: 1 }, { maxWork: 1 }]) {
          const result = await run([flag, alias], undefined, { limits }, overrides);
          assert.equal(result.exitCode, 1, alias);
          assert.ok(Buffer.from(result.stderrHex, "hex").toString().includes("limit exceeded"), alias);
        }
      }
    }
  }
  assert.equal(acquired, 0);
});

test("unknown names reject in either direction before acquiring stdin", async () => {
  let acquired = 0;
  const overrides = { get stdin(): never { acquired++; throw new Error("unexpected stdin acquisition"); } };
  for (const args of [["-f", "NO_SUCH_ENCODING", "-t", "UTF-8"], ["-f", "UTF-8", "-t", "NO_SUCH_ENCODING"]]) {
    const result = await run(args, undefined, {}, overrides);
    assert.equal(result.exitCode, 1);
    assert.ok(Buffer.from(result.stderrHex, "hex").toString().includes("unsupported encoding: NO_SUCH_ENCODING"));
    assert.equal(result.stdoutHex, "");
  }
  assert.equal(acquired, 0);
});
