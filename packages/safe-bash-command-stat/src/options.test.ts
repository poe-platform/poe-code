import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { statFusePath, symlinkFusePath, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createCommandArguments, toByteSource, type FuseFileSystem } from "safe-bash-contracts";
import { createStatCommand, type StatCommandsOptions } from "./index.js";

async function run(args: string[], fs: FuseFileSystem, options: StatCommandsOptions = {}) {
  const values = createCommandArguments(args);
  let stdout = "", stderr = "";
  const result = await createStatCommand(options).execute({
    command: "stat", args: values.args, argumentValues: values, cwd: "/", env: {}, fs,
    stdin: toByteSource(""), signal: new AbortController().signal,
    stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
    stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
  });
  return { ...result, stdout, stderr };
}

// GNU stat(1) accepts separate/attached cache modes, unique option and mode
// prefixes, and the last cache mode. SafeFS has no metadata cache control;
// explicit non-default requests must fail rather than claim a cache guarantee.
test("stat accepts default cache spellings and preserves ordinary metadata", async () => {
  const fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, "/file", new TextEncoder().encode("hello"));
    const before = await statFusePath(fs, "/file");
    for (const args of [[], ["--cached=default"], ["--cached", "default"], ["--c=d"],
      ["--cache", "def"], ["--cached=always", "--cached=default"]]) {
      assert.deepEqual(await run([...args, "--format=%s %n", "/file"], fs), {
        exitCode: 0, stdout: "5 /file\n", stderr: "",
      }, args.join(" "));
    }
    assert.deepEqual(await statFusePath(fs, "/file"), before);
  } finally { await fs.destroy(); }
});

test("stat refuses unsupported cache guarantees before filesystem access", async () => {
  const memory = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(memory, "/file", new TextEncoder().encode("hello"));
    let reads = 0;
    const fs: FuseFileSystem = { ...memory, async lookup(...args) {
      reads++;
      return memory.lookup(...args);
    } };
    for (const mode of ["always", "never", "a", "n"]) for (const args of [[`--cached=${mode}`], ["--cached", mode]]) {
      const result = await run([...args, "-c", "%s", "/file"], fs);
      assert.equal(result.exitCode, 1, args.join(" "));
      assert.equal(result.stdout, "");
      assert.match(result.stderr, /ENOTSUP/);
      assert.match(result.stderr, /metadata cache/);
    }
    assert.equal(reads, 0);
  } finally { await memory.destroy(); }
});

test("stat resolves GNU long-option prefixes and retains symlink and filesystem modes", async () => {
  const fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, "/file", new TextEncoder().encode("hello"));
    await symlinkFusePath(fs, "file", "/link");
    assert.deepEqual(await run(["--d", "--fo", "%s %F", "/link"], fs), {
      exitCode: 0, stdout: "5 regular file\n", stderr: "",
    });
    assert.deepEqual(await run(["--p=%s", "/file"], fs), { exitCode: 0, stdout: "5", stderr: "" });
    assert.deepEqual(await run(["--fi", "--fo=%T", "/link"], fs), {
      exitCode: 0, stdout: "memory\n", stderr: "",
    });
    assert.deepEqual(await run(["--t", "/file"], fs), await run(["--terse", "/file"], fs));
    for (const [short, full] of [["--h", "--help"], ["--v", "--version"]]) {
      assert.deepEqual(await run([short!], fs), await run([full!], fs));
    }
    await writeFuseFile(fs, "/--c=never", new Uint8Array(3));
    assert.deepEqual(await run(["-c", "%s", "--", "--c=never"], fs), {
      exitCode: 0, stdout: "3\n", stderr: "",
    });
  } finally { await fs.destroy(); }
});

test("stat diagnoses ambiguous options, invalid cache modes and missing values", async () => {
  const fs = createMemoryFuseFileSystem();
  try {
    for (const [args, message] of [
      [["--f", "/"], "ambiguous"],
      [["--cached"], "requires an argument"],
      [["--cached=", "/"], "invalid argument"],
      [["--cached=forever", "/"], "invalid argument"],
      [["--cached=NEVER", "/"], "invalid argument"],
      [["--cached=bad", "--cached=default", "/"], "invalid argument"],
      [["--d=yes", "/"], "doesn't allow an argument"],
      [["--te=yes", "/"], "doesn't allow an argument"],
      [["--unknown", "/"], "unrecognized option"],
    ] as const) {
      const result = await run([...args], fs);
      assert.equal(result.exitCode, 1, args.join(" "));
      assert.equal(result.stdout, "");
      assert.ok(result.stderr.includes(message), result.stderr);
    }
  } finally { await fs.destroy(); }
});

test("cache option parsing retains argument and output limits", async () => {
  const fs = createMemoryFuseFileSystem();
  try {
    for (const limits of [{ maxArgumentBytes: 5 }, { maxOutputBytes: 1 }]) {
      const result = await run(["--c=d", "--p=prefix%n", "/"], fs, { limits });
      assert.equal(result.exitCode, 1);
      assert.equal(result.stdout, "");
      assert.match(result.stderr, /EFBIG/);
    }
  } finally { await fs.destroy(); }
});
