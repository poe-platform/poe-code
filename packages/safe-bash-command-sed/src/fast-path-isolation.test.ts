import { writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { createCommandArguments, toByteSource, type CommandDefinition } from "safe-bash-contracts";
import { Budget } from "safe-bash-io-engine/commands/text-programs/shared";
import { createSedCommand } from "./index.js";

async function run(command: CommandDefinition, fs: ReturnType<typeof createMemoryFuseFileSystem>, args: string[], mode: "range" | "sync" | "async") {
  const values = createCommandArguments(args);
  let stdout = "", stderr = "", charges = 0;
  const result = await command.execute({
    command: command.name, args: values.args, argumentValues: values, cwd: "/", env: {}, fs: fs,
    _fastMemoryBackingFs: fs, _hasInfiniteFsOpsLimit: true,
    _chargeFastFsOp() { charges++; },
    stdin: toByteSource(""), signal: new AbortController().signal,
    stdout: {
      ...(mode === "async" ? {} : {
        _scratch4k: new Uint8Array(4096),
        writeSync(bytes: Uint8Array) { stdout += new TextDecoder().decode(bytes); return true; },
      }),
      ...(mode === "range" ? { writeRangeSync(bytes: Uint8Array, length: number) { stdout += new TextDecoder().decode(bytes.subarray(0, length)); return true; } } : {}),
      async write(bytes: Uint8Array) { stdout += new TextDecoder().decode(bytes); },
    },
    stderr: { async write(bytes: Uint8Array) { stderr += new TextDecoder().decode(bytes); } },
  } as Parameters<CommandDefinition["execute"]>[0]);
  return { ...result, stdout, stderr, charges };
}
const bytes = (text: string) => new TextEncoder().encode(text);

test("sed falls back to asynchronous output when a synchronous sink declines", async () => {
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, '/input', bytes('foo\n'.repeat(20000)));
  let stdout = '';
  let declined = 0;
  const result = await createSedCommand().execute({
    command: 'sed', args: ['s/foo/bar/', '/input'], cwd: '/', env: {}, fs: fs,
    stdin: toByteSource(''), signal: new AbortController().signal,
    stdout: {
      ...{ writeSync() { declined++; return false; } },
      async write(chunk) { stdout += new TextDecoder().decode(chunk); },
    },
    stderr: { async write() {} },
  });
  assert.equal(result.exitCode, 0);
  assert.ok(declined > 0);
  assert.equal(stdout, 'bar\n'.repeat(20000));
});

for (const mode of ["range", "sync", "async"] as const) test(`pair substitutions remain isolated from general commands and other tenants: ${mode}`, async () => {
  const fs = createMemoryFuseFileSystem(), other = createMemoryFuseFileSystem();
  const input = Array.from({ length: 50 }, (_, i) => `foo:line${i}:baz:tail\n`).join("");
  await writeFuseFile(fs, "/big", bytes(input));
  await writeFuseFile(other, "/secret", bytes("SECRET_TENANT_B_DATA\n"));
  const command = createSedCommand();
  for (let i = 0; i < 3; i++) {
    const result = await run(command, fs, ["s/^foo:/FOO:/g; s/:baz:/:BAZ:/g", "/big"], mode);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stdout, input.replaceAll("foo:", "FOO:").replaceAll(":baz:", ":BAZ:"));
    assert.equal((await run(command, other, ["s/x/y/", "/secret"], mode)).stdout, "SECRET_TENANT_B_DATA\n");
  }
});

for (const mode of ["range", "sync", "async"] as const) test(`warm pair output survives unrelated sed output: ${mode}`, async () => {
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/big.txt", bytes("alpha_beta_gamma\n".repeat(100)));
  await writeFuseFile(fs, "/other.txt", bytes("CORRUPTED_PREFIX_FROM_OTHER_SED\n"));
  const command = createSedCommand();
  const args = ["s/^alpha/ALPHA/; s/beta/BETA/", "/big.txt"];
  const expected = "ALPHA_BETA_gamma\n".repeat(100);
  for (let invocation = 0; invocation < 2; invocation++) {
    const result = await run(command, fs, args, mode);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stdout, expected);
  }
  const unrelated = await run(command, fs, ["s/OTHER/GENERAL/", "/other.txt"], mode);
  assert.equal(unrelated.exitCode, 0, unrelated.stderr);
  assert.equal(unrelated.stdout, "CORRUPTED_PREFIX_FROM_GENERAL_SED\n");
  const replay = await run(command, fs, args, mode);
  assert.equal(replay.exitCode, 0, replay.stderr);
  assert.equal(replay.stdout, expected);
});

for (const content of [
  "foo mid baz end\n".repeat(40) + "foo mid baz baz end\n",
  ("foo " + "m".repeat(1000) + " baz end\n").repeat(66),
]) test(`pair execution never discards charged work (${content.length} bytes)`, async (t) => {
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/input", bytes(content));
  const command = createSedCommand();
  const args = ["s/^foo/WARM/;s/baz/qux/g", "/input"];
  const expected = content.replaceAll("foo", "WARM").replaceAll("baz", "qux");
  for (let invocation = 0; invocation < 2; invocation++) {
    const budgets = new Set<Budget>();
    const step = Budget.prototype.step;
    const spy = t.mock.method(Budget.prototype, "step", function (this: Budget, ...args: Parameters<Budget["step"]>) {
      budgets.add(this);
      return step.apply(this, args);
    });
    const result = await run(command, fs, args, "range");
    spy.mock.restore();
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stdout, expected);
    assert.equal(budgets.size, 1, "all parsing and execution work must use one execution budget");
  }
});

test("pair substitutions enforce finite step limits on cold and warm programs", async () => {
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/input", bytes("foo mid baz end\n".repeat(40) + "foo mid baz baz end\n"));
  const command = createSedCommand({ maxSteps: 100 });
  const args = ["s/^foo/LIMIT/;s/baz/qux/g", "/input"];
  for (let invocation = 0; invocation < 2; invocation++) {
    const result = await run(command, fs, args, "range");
    assert.equal(result.exitCode, 2);
    assert.match(result.stderr, /execution step limit exceeded/);
    assert.equal((await run(createSedCommand(), fs, args, "range")).exitCode, 0);
  }
});

for (const pattern of ["foo", "^foo"]) {
  for (const [address, selected] of [
    ["1", [1]],
    ["2!", [1, 3, 4]],
    ["1,2", [1, 2]],
    ["/match/", [1, 3]],
    ["/skip/!", [1, 3]],
    ["/match/,2", [1, 2, 3]],
  ] as const) {
    for (const mode of ["range", "sync", "async"] as const) {
      test(`paired file substitutions honor ${address} with ${pattern} and ${mode} output`, async () => {
        const fs = createMemoryFuseFileSystem();
        const words = ["match", "skip", "match", "skip"];
        await writeFuseFile(fs, "/input", bytes(words.map(word => `foo ${word} baz\n`).join("")));
        const result = await run(createSedCommand(), fs, [`${address}s/${pattern}/BAR/;s/baz/QUX/`, "/input"], mode);
        assert.equal(result.exitCode, 0, result.stderr);
        assert.equal(result.stderr, "");
        assert.equal(result.stdout, words.map((word, index) =>
          `${(selected as readonly number[]).includes(index + 1) ? "BAR" : "foo"} ${word} QUX\n`
        ).join(""));
      });
    }
  }
}
