import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem, mkdirFusePath, setattrFusePath, symlinkFusePath, writeFuseFile } from "@poe-code/safe-fs";
import { toByteSource } from "safe-bash-contracts";
import { createLsCommand } from "./index.js";

// GNU coreutils 9.7: without separate author metadata, author is the owner.
// It follows the group column and is independent of -g/-o suppression.
for (const [args, expected] of [
  [["-n", "--author"], "-rw-r--r-- 1 17 23 17 0 X /file\n"],
  [["--author", "-ng"], "-rw-r--r-- 1 23 17 0 X /file\n"],
  [["-no", "--author"], "-rw-r--r-- 1 17 17 0 X /file\n"],
  [["-ngo", "--author"], "-rw-r--r-- 1 17 0 X /file\n"],
  [["-nG", "--author"], "-rw-r--r-- 1 17 17 0 X /file\n"],
  [["-n"], "-rw-r--r-- 1 17 23 0 X /file\n"],
  [["--author"], "/file\n"],
  [["--author", "-nC"], "/file\n"],
] as const) test(`ls ${args.join(" ")} uses supplied owner metadata`, async () => {
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/file", new Uint8Array());
  await setattrFusePath(fs, "/file", { mode: 0o644 });
  const lookup = fs.lookup, getattr = fs.getattr;
  fs.lookup = async (...args) => {
    const entry = await lookup(...args);
    return { ...entry, attr: { ...entry.attr, uid: 17, gid: 23 } };
  };
  fs.getattr = async (...args) => ({ ...await getattr(...args), uid: 17, gid: 23 });
  let stdout = "", stderr = "";
  const result = await createLsCommand().execute({
    command: "ls", args: [...args, "--time-style=+X", "/file"], fs, cwd: "/", env: { TZ: "UTC" },
    stdin: toByteSource(""), signal: new AbortController().signal,
    stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
    stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
  });
  assert.deepEqual({ ...result, stdout, stderr }, { exitCode: 0, stdout: expected, stderr: "" });
});

test("ls --author retains an unknown column when child metadata is unavailable", async () => {
  const fs = createMemoryFuseFileSystem();
  await mkdirFusePath(fs, "/dir");
  await symlinkFusePath(fs, "missing", "/dir/link");
  let stdout = "", stderr = "";
  const result = await createLsCommand().execute({
    command: "ls", args: ["-nL", "--author", "/dir"], fs, cwd: "/", env: { TZ: "UTC" },
    stdin: toByteSource(""), signal: new AbortController().signal,
    stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
    stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
  });
  assert.equal(result.exitCode, 1);
  assert.equal(stdout, "total 0\nl????????? ? ? ? ? ? ? link\n");
  assert.ok(stderr.includes("ENOENT"), stderr);
});
