import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { createBytePipe, createCommandArguments, type CommandDefinition } from "safe-bash-contracts";
import { createDfCommand, evalSyncDf } from "./index.js";

const mounts = [{ source: "root", target: "/", fstype: "vfs", totalBytes: 8192,
  usedBytes: 1024, totalInodes: 10, usedInodes: 2 }];

async function execute(command: CommandDefinition, args: readonly string[]) {
  const stdout = createBytePipe();
  const stderr = createBytePipe();
  const result = await command.execute({
    command: "df", args, cwd: "/", env: {}, fs: createMemoryFuseFileSystem(),
    stdin: createBytePipe().readable, stdout: stdout.writable, stderr: stderr.writable,
    signal: new AbortController().signal,
  });
  await stdout.close();
  await stderr.close();
  const output: Uint8Array[] = [];
  const errors: Uint8Array[] = [];
  for await (const chunk of stdout.readable) output.push(chunk);
  for await (const chunk of stderr.readable) errors.push(chunk);
  return { ...result, stdout: Buffer.concat(output).toString(), stderr: Buffer.concat(errors).toString() };
}

test("df rejects oversized arguments without encoding them or scanning past the byte cap", async (t) => {
  const oversized = "a".repeat(64);
  const args = createCommandArguments([oversized]).args;
  const command = createDfCommand({ mounts, limits: { maxArgumentBytes: 1 } });
  const encode = t.mock.method(TextEncoder.prototype, "encode");
  const codePointAt = t.mock.method(String.prototype, "codePointAt");
  assert.deepEqual(await execute(command, args), {
    exitCode: 1, stdout: "", stderr: "df: argument budget exceeded\n",
  });
  assert.ok(encode.mock.calls.every(call => call.arguments[0] !== oversized));
  assert.equal(codePointAt.mock.callCount(), 2);
});

for (const [value, bytes] of [
  ["a", 1], ["é", 2], ["ࠀ", 3], ["😀", 4], ["\ud800", 3], ["\udc00", 3],
] as const) {
  test(`df shares exact UTF-8 argument boundaries with sync evaluation: ${JSON.stringify(value)}`, async () => {
    // Count across arguments; -x consumes two bytes before the type name.
    const args = ["-x", value];
    for (const maxArgumentBytes of [bytes + 1, bytes + 2, Infinity, undefined]) {
      const command = createDfCommand({ mounts,
        ...(maxArgumentBytes === undefined ? {} : { limits: { maxArgumentBytes } }),
      });
      const result = await execute(command, args);
      const sync = evalSyncDf(args, "/", {}, () => undefined, command.execute);
      if (maxArgumentBytes === bytes + 1) {
        assert.deepEqual(result, { exitCode: 1, stdout: "", stderr: "df: argument budget exceeded\n" });
        assert.equal(sync, undefined);
      } else {
        assert.equal(result.exitCode, 0);
        assert.equal(result.stderr, "");
        assert.ok(result.stdout.includes("root"));
        assert.equal(result.stdout, sync);
      }
    }
  });
}
