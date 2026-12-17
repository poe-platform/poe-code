import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { createBytePipe, createCommandArguments } from "safe-bash-contracts";
import { createWhoamiCommand } from "./index.js";

async function runWhoami(args: string[], env: Record<string, string> = {}) {
  const fs = createMemoryFuseFileSystem();
  const stdoutPipe = createBytePipe();
  const stderrPipe = createBytePipe();
  const cmd = createWhoamiCommand();
  const result = await cmd.execute({
    command: "whoami",
    args: createCommandArguments(args).args,
    cwd: "/",
    env,
    fs: fs,
    stdin: createBytePipe().readable,
    stdout: stdoutPipe.writable,
    stderr: stderrPipe.writable,
    signal: new AbortController().signal,
  });
  await stdoutPipe.close();
  await stderrPipe.close();
  const readAll = async (src: typeof stdoutPipe.readable) => {
    const chunks: Uint8Array[] = [];
    for await (const c of src) chunks.push(c);
    return Buffer.concat(chunks).toString("utf8");
  };
  return {
    exitCode: result.exitCode,
    stdout: await readAll(stdoutPipe.readable),
    stderr: await readAll(stderrPipe.readable),
  };
}

test("whoami default, env overrides, and error handling", async () => {
  assert.equal((await runWhoami([])).stdout, "sandbox\n");
  assert.equal((await runWhoami([], { USER: "alice" })).stdout, "alice\n");
  assert.equal((await runWhoami([], { EUID: "0" })).stdout, "root\n");
  assert.equal((await runWhoami(["extra"])).exitCode, 1);
  assert.match((await runWhoami(["--version"])).stdout, /whoami \(GNU coreutils\) 9\.7/);
});

// GNU coreutils v9.7 whoami.c, system.h and gnulib version-etc.c.
test("GNU version banner and locale-sensitive help", async () => {
  assert.deepEqual(await runWhoami(["--version"]), {
    exitCode: 0, stderr: "", stdout: `whoami (GNU coreutils) 9.7
Copyright (C) 2025 Free Software Foundation, Inc.
License GPLv3+: GNU GPL version 3 or later <https://gnu.org/licenses/gpl.html>.
This is free software: you are free to change and redistribute it.
There is NO WARRANTY, to the extent permitted by law.

Written by Richard Mlynarik.
`,
  });
  for (const [env, translationHint] of [
    [{}, true], [{ LANG: "en_US.UTF-8" }, false],
    [{ LANG: "en_US.UTF-8", LC_MESSAGES: "C" }, true],
    [{ LC_ALL: "C", LC_MESSAGES: "en_US.UTF-8" }, true],
    [{ LC_ALL: "", LC_MESSAGES: "en_GB.UTF-8" }, false],
    [{ LANG: "de_DE.UTF-8", LANGUAGE: "de" }, true],
  ] as const) {
    const result = await runWhoami(["--help"], env);
    assert.equal(result.exitCode, 0);
    assert.equal(result.stderr, "");
    assert.ok(result.stdout.startsWith("Usage: whoami [OPTION]...\n"));
    assert.equal(result.stdout.includes("Report any translation bugs"), translationHint);
  }
});

test("extra operand quoting respects character locale and retains C diagnostics", async () => {
  for (const [env, utf8] of [
    [{}, false], [{ LC_ALL: "C.UTF-8" }, true],
    [{ LC_ALL: "C", LANG: "en_US.UTF-8" }, false],
    [{ LC_ALL: "", LC_CTYPE: "C.utf8", LANG: "C" }, true],
    [{ LC_MESSAGES: "C", LANG: "de_DE.UTF-8", LANGUAGE: "de" }, true],
    [{ LC_CTYPE: "POSIX", LANG: "en_US.UTF-8" }, false],
  ] as const) {
    for (const [operand, quoted] of [
      ["extra", utf8 ? "‘extra’" : "'extra'"],
      ["café", utf8 ? "‘café’" : "'caf\\303\\251'"],
      ["a'b", utf8 ? "‘a'b’" : "'a\\'b'"],
      ["a’b", utf8 ? "‘a\\’b’" : "'a\\342\\200\\231b'"],
      ["a\nb", utf8 ? "‘a\\nb’" : "'a\\nb'"],
    ]) {
      assert.deepEqual(await runWhoami([operand!], env), {
        exitCode: 1, stdout: "", stderr: `whoami: extra operand ${quoted}\nTry 'whoami --help' for more information.\n`,
      });
    }
    assert.deepEqual(await runWhoami([], { ...env, EUID: "0" }), { exitCode: 0, stdout: "root\n", stderr: "" });
  }
});
