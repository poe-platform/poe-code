import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createRgCommand } from "./index.js";
import { Matcher } from "./matcher.js";
import { Printer } from "./output.js";

async function search(flags: string[], input: string | Uint8Array[], command = createRgCommand()) {
  const values = createCommandArguments([...flags, "-"]);
  let stdout = "", stderr = "";
  const result = await command.execute({
    command: "rg", args: values.args, argumentValues: values, cwd: "/", env: {},
    fs: createMemoryFuseFileSystem(), stdin: typeof input === "string" ? toByteSource(input) : (async function* () { yield* input; })(), signal: new AbortController().signal,
    stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
    stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
  });
  return { stdout, stderr, exitCode: result.exitCode };
}

for (const [flags, expected, exitCode] of [
  [["-c", "x"], "512\n", 0],
  [["-c", "z"], "", 1],
  [["-n", "x"], Array.from({ length: 512 }, (_, i) => `${i + 1}:x\n`).join(""), 0],
] as const) {
  test(`literal ${flags.join(" ")} reuses consumed records within one invocation`, async t => {
    const rows = new Set<object>();
    const original = Matcher.prototype.batchSync;
    t.mock.method(Matcher.prototype, "batchSync", function (this: Matcher, ...args: Parameters<typeof original>) {
      for (const row of args[0]) rows.add(row);
      return original.apply(this, args);
    });
    const command = createRgCommand();
    const previous = new Set<object>();
    for (let run = 0; run < 2; run++) {
      rows.clear();
      assert.deepEqual(await search([...flags], "x\n".repeat(512), command), { stdout: expected, stderr: "", exitCode });
      assert.equal(rows.size, 128, "allocate one batch of records, not one record per input line");
      for (const row of rows) assert.ok(!previous.has(row), "input records must not survive into another invocation");
      for (const row of rows) previous.add(row);
    }
  });
}

test("concurrent literal searches keep their records stable through delayed output", async t => {
  const original = Printer.prototype.record;
  t.mock.method(Printer.prototype, "record", async function (this: Printer, ...args: Parameters<typeof original>) {
    const line = args[1];
    const before = [line.number, line.offset, ...line.bytes, ...line.content, ...line.rawBytes];
    await new Promise<void>(resolve => setImmediate(resolve));
    await original.apply(this, args);
    assert.deepEqual([line.number, line.offset, ...line.bytes, ...line.content, ...line.rawBytes], before);
  });
  const command = createRgCommand();
  const results = await Promise.all(["x", "y"].map(char => search(["-nb", char], `${char}\n`.repeat(257), command)));
  for (const [index, char] of ["x", "y"].entries()) {
    assert.deepEqual(results[index], {
      stdout: Array.from({ length: 257 }, (_, i) => `${i + 1}:${i * 2}:${char}\n`).join(""), stderr: "", exitCode: 0,
    });
  }
});

for (const [label, flags, input, expected] of [
  ["UTF-8 and CRLF", ["--crlf", "-nb", "x"], "éx\r\n".repeat(257), Array.from({ length: 257 }, (_, i) => `${i + 1}:${i * 5}:éx\r\n`).join("")],
  ["long records and partial tail", ["-c", "x"], `${"x".repeat(70000)}\n`.repeat(3) + "x", "4\n"],
  ["NUL binary notice", ["x"], "z\n".repeat(256) + "x\0z\n", 'binary file matches (found "\\0" byte around offset 513)\n'],
  ["NUL records", ["--null-data", "-c", "x"], "x\0".repeat(257), "257\n"],
  ["before-context across batches", ["-B", "257", "x"], Array.from({ length: 257 }, (_, i) => `context-${i}\n`).join("") + "x\n", Array.from({ length: 257 }, (_, i) => `context-${i}\n`).join("") + "x\n"],
  ["after-context across batches", ["-A", "2", "x"], "z\n".repeat(127) + "x\na\nb\nz\n", "x\na\nb\n"],
  ["replacement", ["-r", "y", "x"], "xx\n".repeat(257), "yy\n".repeat(257)],
] as const) {
  test(`literal batching preserves ${label}`, async () => {
    const expectedResult = { stdout: expected, stderr: "", exitCode: 0 };
    assert.deepEqual(await search([...flags], input), expectedResult);
    const bytes = new TextEncoder().encode(input);
    const chunks = [bytes.subarray(0, 513), bytes.subarray(513, 1027), bytes.subarray(1027)];
    assert.deepEqual(await search([...flags], chunks), expectedResult);
  });
}
