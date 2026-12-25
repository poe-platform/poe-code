import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { toByteSource } from "safe-bash-contracts";
import { createSedCommand } from "./index.js";

async function run(args: string[], input: string, fs = createMemoryFuseFileSystem()) {
  let stdout = "", stderr = "";
  const result = await createSedCommand().execute({
    command: "sed", args, cwd: "/", env: { LC_ALL: "C" }, fs,
    stdin: toByteSource(input), signal: new AbortController().signal,
    stdout: { async write(chunk) { stdout += Buffer.from(chunk).toString(); } },
    stderr: { async write(chunk) { stderr += Buffer.from(chunk).toString(); } },
  });
  return { ...result, stdout, stderr };
}

// Recorded GNU sed 4.9, LC_ALL=C: reject these before emitting any input.
for (const pattern of ["a**", "a\\+*", "a\\{1,2\\}*"]) {
  for (const program of [`s/${pattern}/X/g`, `/${pattern}/p`]) {
    test(`sed rejects invalid BRE repetition: ${program}`, async () => {
      const result = await run([program], "aa b\n");
      assert.equal(result.exitCode, 1);
      assert.equal(result.stdout, "");
      assert.match(result.stderr, /repetition/);
    });
  }
  test(`invalid BRE repetition cannot publish in-place output: ${pattern}`, async () => {
    const fs = createMemoryFuseFileSystem();
    const input = Buffer.from("aa b\n");
    await writeFuseFile(fs, "/input", input);
    await writeFuseFile(fs, "/input.bak", Buffer.from("previous\n"));
    try {
      const result = await run(["-i.bak", `s/${pattern}/X/g`, "/input"], "", fs);
      assert.equal(result.exitCode, 1);
      assert.equal(result.stdout, "");
      assert.deepEqual(await readFuseFile(fs, "/input"), new Uint8Array(input));
      assert.equal(Buffer.from(await readFuseFile(fs, "/input.bak")).toString(), "previous\n");
      assert.equal((await readFuseDirectory(fs, "/")).length, 2);
    } finally { await fs.destroy(); }
  });
}

for (const args of [["-E", "s/a**/X/g"], ["s/a\\+\\?/X/g"], ["s/a*\\+/X/g"]]) {
  test(`sed retains GNU-valid repetition: ${args.join(" ")}`, async () => {
    assert.deepEqual(await run(args, "aa b\n"), { exitCode: 0, stdout: "X XbX\n", stderr: "" });
  });
}
