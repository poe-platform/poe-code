import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { statFusePath, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createChmodCommand, type ChmodLimits } from "./index.js";

async function run(args: readonly string[], env: Record<string, string>, limits: Partial<ChmodLimits> = {}) {
  const fs = createMemoryFuseFileSystem();
  for (const name of ["file", "-v", "-w", "--preserve-root", "--", "--help", "--version", "--he"]) {
    await writeFuseFile(fs, `/${name}`, new Uint8Array(), { mode: 0o600 });
  }
  const values = createCommandArguments(args);
  let stdout = "", stderr = "";
  const result = await createChmodCommand({ umask: 0, limits }).execute({
    command: "chmod", args: values.args, argumentValues: values, cwd: "/", env, fs,
    stdin: toByteSource(""), signal: new AbortController().signal,
    stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
    stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
  });
  return { ...result, stdout, stderr, fs };
}

const verboseFile = "mode of 'file' changed from 0600 (rw-------) to 0644 (rw-r--r--)\n";
const verboseFlag = "mode of '-v' changed from 0600 (rw-------) to 0644 (rw-r--r--)\n";

for (const option of ["--help", "--version", "--he"]) {
  for (const env of [{}, { POSIXLY_CORRECT: "1" }, { POSIXLY_CORRECT: "" }] as Record<string, string>[]) {
    for (const [args, changesModes] of [
      [["u+x", "file", option], env.POSIXLY_CORRECT !== undefined],
      [[option, "u+x", "file"], false],
      [["--", "u+x", "file", option], true],
    ] as const) test(`chmod information boundary ${JSON.stringify(env)} ${args.join(" ")}`, async () => {
      const result = await run(args, env);
      assert.equal(result.exitCode, 0, result.stderr);
      assert.equal(result.stderr, "");
      if (changesModes) assert.equal(result.stdout, "");
      else assert.match(result.stdout, option === "--version" ? /^chmod \(safe-bash virtual implementation\)\n$/ : /^Usage: chmod /);
      for (const name of ["file", option]) {
        assert.equal((await statFusePath(result.fs, `/${name}`)).mode! & 0o777, changesModes ? 0o700 : 0o600, name);
      }
    });
  }
}

// GNU getopt REQUIRE_ORDER applies when POSIXLY_CORRECT exists, even if empty.
for (const POSIXLY_CORRECT of ["1", ""]) {
  for (const [args, changed, expectedMode, stdout] of [
    [["644", "file", "-v"], ["file", "-v"], 0o644, ""],
    [["644", "file", "--preserve-root"], ["file", "--preserve-root"], 0o644, ""],
    [["644", "file", "-w"], ["file", "-w"], 0o644, ""],
    [["644", "file", "--", "-v"], ["file", "--", "-v"], 0o644, ""],
    [["-v", "644", "file", "-v"], ["file", "-v"], 0o644, verboseFile + verboseFlag],
    [["--", "644", "file", "-v", "-w", "--preserve-root"], ["file", "-v", "-w", "--preserve-root"], 0o644, ""],
    [["-w", "file", "-w"], ["file", "-w"], 0o400, ""],
    [["--ref", "file", "-v", "--", "-w"], ["-w"], 0o600, "mode of '-w' retained as 0600 (rw-------)\n"],
  ] as const) test(`POSIXLY_CORRECT=${JSON.stringify(POSIXLY_CORRECT)} chmod ${args.join(" ")}`, async () => {
    const result = await run(args, { POSIXLY_CORRECT });
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stderr, "");
    assert.equal(result.stdout, stdout);
    for (const name of ["file", "-v", "-w", "--preserve-root", "--"]) {
      assert.equal((await statFusePath(result.fs, `/${name}`)).mode! & 0o777,
        changed.some(changedName => changedName === name) ? expectedMode : 0o600, name);
    }
  });
}

test("chmod still permutes options when POSIXLY_CORRECT is absent", async () => {
  const result = await run(["644", "file", "--preserve-root", "-v"], {});
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stderr, "");
  assert.equal(result.stdout, verboseFile);
  assert.equal((await statFusePath(result.fs, "/file")).mode! & 0o777, 0o644);
  assert.equal((await statFusePath(result.fs, "/-v")).mode! & 0o777, 0o600);
  assert.equal((await statFusePath(result.fs, "/--preserve-root")).mode! & 0o777, 0o600);
});

test("POSIX option boundaries preserve argument, entry and output limits", async () => {
  for (const [args, limits, message, fileMode, flagMode, stdout] of [
    [["644", "file", "-v"], { maxArguments: 2 }, "argument limit", 0o600, 0o600, ""],
    [["644", "file", "-v"], { maxArgumentBytes: 8 }, "argument limit", 0o600, 0o600, ""],
    [["644", "file", "-v"], { maxEntries: 1 }, "traversal limit", 0o644, 0o600, ""],
    [["-v", "644", "file", "-v"], { maxOutputBytes: verboseFile.length }, "output limit", 0o644, 0o644, verboseFile],
  ] as const) {
    const result = await run(args, { POSIXLY_CORRECT: "1" }, limits);
    assert.equal(result.exitCode, 1);
    assert.ok(result.stderr.includes(message), result.stderr);
    assert.equal(result.stdout, stdout);
    assert.equal((await statFusePath(result.fs, "/file")).mode! & 0o777, fileMode);
    assert.equal((await statFusePath(result.fs, "/-v")).mode! & 0o777, flagMode);
  }
});
