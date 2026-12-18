import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { FsError, toByteSource, type CommandContext } from "safe-bash-contracts";
import { createColumnCommand, type ColumnCommandsOptions } from "./index.js";

async function run(args: readonly string[], input: string, options: ColumnCommandsOptions = {}, stdout?: CommandContext["stdout"]) {
  const chunks: Uint8Array[] = [];
  let stderr = "";
  const result = await createColumnCommand(options).execute({
    command: "column", args, cwd: "/", env: {}, fs: createMemoryFuseFileSystem(),
    signal: new AbortController().signal, stdin: toByteSource(input),
    stdout: stdout ?? { async write(bytes) { assert.ok(bytes.length <= 8192); chunks.push(Uint8Array.from(bytes)); } },
    stderr: { async write(bytes) { stderr += Buffer.from(bytes).toString(); } },
  });
  return { ...result, stdout: Buffer.concat(chunks), stderr };
}

for (const option of ["-o", "--output-separator"]) {
  test(`${option} emits a literal tab separator`, async () => {
    const result = await run(["-t", option, "\t"], "a b\n");
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stderr, "");
    assert.deepEqual(result.stdout, Buffer.from([0x61, 0x09, 0x62, 0x0a]));
  });
}

for (const formatting of [[], ["-R", "2"]]) {
  const args = ["-t", "-o", "\t", ...formatting];
  const label = formatting.length ? "right-aligned" : "simple";

  test(`${label} tab-separated tables preserve empty fields and missing suffixes`, async () => {
    const result = await run([...args, "-s", ":"], "a::c\nb\n");
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stdout.toString(), "a\t\tc\nb\t\t\n");
  });

  test(`${label} tab separators consume one output byte`, async () => {
    for (const maxOutputBytes of [4, 3]) {
      const result = await run(args, "a b\n", { limits: { maxOutputBytes } });
      assert.equal(result.exitCode, maxOutputBytes === 4 ? 0 : 1, result.stderr);
      assert.equal(result.stdout.toString(), maxOutputBytes === 4 ? "a\tb\n" : "a\tb");
      if (maxOutputBytes === 4) assert.equal(result.stderr, "");
      else assert.match(result.stderr, /output limit/);
    }
  });

  test(`${label} tab output uses bounded writes and stops after sink failure`, async () => {
    const input = "a b\n".repeat(5000);
    const complete = await run(args, input);
    assert.equal(complete.exitCode, 0, complete.stderr);
    assert.equal(complete.stdout.toString(), "a\tb\n".repeat(5000));
    let writes = 0, failed = false;
    const chunks: Uint8Array[] = [];
    const result = await run(args, input, {}, { async write(bytes) {
      assert.equal(failed, false, "no writes after a sink failure");
      assert.ok(bytes.length <= 8192);
      writes++;
      if (bytes.length > 8000) {
        failed = true;
        throw new FsError("EPIPE", { message: "tab sink closed" });
      }
      chunks.push(Uint8Array.from(bytes));
    } });
    assert.equal(result.exitCode, 1);
    assert.equal(failed, true);
    assert.ok(writes > 1);
    assert.match(result.stderr, /tab sink closed/);
    const prefix = Buffer.concat(chunks);
    assert.deepEqual(prefix, complete.stdout.subarray(0, prefix.length));
  });
}

test("tab separators preserve right alignment and the existing eight-column layout width", async () => {
  const aligned = await run(["-t", "-o", "\t", "-R", "2"], "a 1\nb 22\n");
  assert.equal(aligned.exitCode, 0, aligned.stderr);
  assert.equal(aligned.stdout.toString(), "a\t 1\nb\t22\n");
  const truncated = await run(["-t", "-o", "\t", "-T", "1", "-c", "12"], "abcdef x\n");
  assert.equal(truncated.exitCode, 0, truncated.stderr);
  assert.equal(truncated.stdout.toString(), "abc\tx\n");
});

test("allowing tab separators retains ANSI escape restrictions", async () => {
  const result = await run(["-t", "-o", "\t\x1b[31m"], "a b\n");
  assert.equal(result.exitCode, 1);
  assert.equal(result.stdout.length, 0);
  assert.match(result.stderr, /unsupported control or non-scalar U\+001B/);
});
