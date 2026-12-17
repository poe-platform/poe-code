import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { mkdirFusePath, readFuseFile, symlinkFusePath, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createRealpathCommand } from "./index.js";

// GNU coreutils 9.7 requires canonicalized relative bases to be directories
// only in canonicalize-existing mode (src/realpath.c).
for (const option of ["--relative-to", "--relative-base"]) {
 test(`realpath -e validates ${option} as a directory`, async () => {
  const fs = createMemoryFuseFileSystem();
  await mkdirFusePath(fs, "/work");
  await writeFuseFile(fs, "/work/file", new TextEncoder().encode("unchanged"));
  await symlinkFusePath(fs, "/work/file", "/file-link");
  await symlinkFusePath(fs, "/work", "/dir-link");
  for (const base of ["/work/file", "/file-link"]) {
   const result = await run(["-e", `${option}=${base}`, "/work/file"]);
   assert.equal(result.exitCode, 1);
   assert.equal(result.stdout, "");
   assert.equal(result.stderr, "realpath: ENOTDIR: not a directory '/work/file'\n");
  }
  for (const base of ["/work", "/dir-link"]) {
   assert.deepEqual(await run(["-e", `${option}=${base}`, "/work/file"]), {
    exitCode: 0, stdout: "file\n", stderr: "",
   });
  }
  for (const mode of ["-E", "-m"]) {
   assert.deepEqual(await run([mode, `${option}=/work/file`, "/work/file"]), {
    exitCode: 0, stdout: ".\n", stderr: "",
   });
  }
  assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/work/file")), "unchanged");

  async function run(args: string[]) {
   const values = createCommandArguments(args);
   let stdout = "";
   let stderr = "";
   const result = await createRealpathCommand().execute({
    command: "realpath", args: values.args, argumentValues: values, cwd: "/", env: {},
    fs, stdin: toByteSource(""), signal: new AbortController().signal,
    stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
    stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
   });
   return { exitCode: result.exitCode, stdout, stderr };
  }
 });
}
