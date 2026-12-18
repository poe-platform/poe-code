import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { createCommandArguments, shellValueFromBytes, toByteSource } from "safe-bash-contracts";
import { command, settings } from "./table-text/internal.js";

for (const [label, value, length] of [
  ["raw byte", shellValueFromBytes(Uint8Array.of(255)), 1],
  ["ASCII", "a", 1],
  ["UTF-8", "é", 2],
  ["replacement character", "�", 3],
] as const) {
  for (const admitted of [true, false]) {
    test(`argument limit ${admitted ? "accepts" : "rejects"} ${label} at its original byte boundary`, async () => {
      const values = createCommandArguments([value, "x"]);
      let stdout = "", stderr = "", handled = false;
      const result = await command("comm", settings({ limits: {
        maxArgumentBytes: length + (admitted ? 1 : 0),
      } }), async (_context, budget) => {
        handled = true;
        await budget.output([Uint8Array.of(111, 107)]);
        return { exitCode: 0 };
      }).execute({
        command: "comm", args: values.args, argumentValues: values,
        cwd: "/", env: {}, fs: createMemoryFuseFileSystem(), stdin: toByteSource(""),
        stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
        stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
        signal: new AbortController().signal,
      });
      assert.deepEqual({ ...result, stdout, stderr, handled }, admitted
        ? { exitCode: 0, stdout: "ok", stderr: "", handled: true }
        : { exitCode: 1, stdout: "", stderr: "comm: EFBIG: table-text argument limit exceeded\n", handled: false });
    });
  }
}

test("one raw argument byte fits a one-byte budget", async () => {
  const values = createCommandArguments([shellValueFromBytes(Uint8Array.of(255))]);
  const result = await command("comm", settings({ limits: { maxArgumentBytes: 1 } }), () => ({ exitCode: 0 })).execute({
    command: "comm", args: values.args, argumentValues: values,
    cwd: "/", env: {}, fs: createMemoryFuseFileSystem(), stdin: toByteSource(""),
    stdout: { async write() { assert.fail("unexpected output"); } },
    stderr: { async write() {} }, signal: new AbortController().signal,
  });
  assert.equal(result.exitCode, 0);
});
