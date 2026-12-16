import assert from "node:assert/strict";
import { test } from "node:test";
import { run } from "./test-helpers.js";

// util-linux v2.40.4 text-utils/hexdump.c supplies hd's canonical format
// only when no explicit format was selected.
const canonical = "00000000  61 62 63                                          |abc|\n";
const octal = "0000000 141 142 143" + " ".repeat(52) + "\n";

for (const [args, expected] of [
  [[], canonical + "00000003\n"],
  [["-v"], canonical + "00000003\n"],
  [["-C"], canonical + "00000003\n"],
  [["--canonical"], canonical + "00000003\n"],
  [["-b"], octal + "0000003\n"],
  [["-e", '1/1 "%02x\\n"'], "61\n62\n63\n"],
  [["-bC"], octal + canonical + "00000003\n"],
] as const) {
  test(`util-linux hd ${args.join(" ")} selects only the requested formats`, async () => {
    const result = await run([...args], Buffer.from("abc"), { dialect: "util-linux" }, {}, "hd");
    assert.deepEqual(result, { exitCode: 0, stdout: Buffer.from(expected).toString("hex"), stderr: "" });
  });
}

for (const dialect of [undefined, "bsd"] as const) {
  test(`${dialect ?? "default"} hd retains the canonical prefix for explicit octal`, async () => {
    const result = await run(["-b"], Buffer.from("abc"), dialect ? { dialect } : {}, {}, "hd");
    assert.deepEqual(result, { exitCode: 0, stdout: Buffer.from(canonical + octal + "0000003\n").toString("hex"), stderr: "" });
  });

  test(`${dialect ?? "default"} hd still rejects -C`, async () => {
    const result = await run(["-C"], Buffer.from("abc"), dialect ? { dialect } : {}, {}, "hd");
    assert.equal(result.exitCode, 1);
    assert.equal(result.stdout, "");
    assert.ok(Buffer.from(result.stderr, "hex").toString().startsWith("usage: hexdump "));
  });
}

test("util-linux hd counts explicit formats without charging a canonical default", async () => {
  const options = { dialect: "util-linux" as const, limits: { maxFormats: 1 } };
  const result = await run(["-b"], Buffer.from("abc"), options, {}, "hd");
  assert.deepEqual(result, { exitCode: 0, stdout: Buffer.from(octal + "0000003\n").toString("hex"), stderr: "" });
  const exceeded = await run(["-bC"], Buffer.from("abc"), options, {}, "hd");
  assert.deepEqual(exceeded, { exitCode: 1, stdout: "", stderr: Buffer.from("hd: format count limit exceeded\n").toString("hex") });
});
