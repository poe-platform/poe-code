import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { toByteSource } from "safe-bash-contracts";
import { createMoreCommand } from "./index.js";

test("more uses its published pager for per-file banners, selection and numbering", async t => {
  const fs = createMemoryFuseFileSystem();
  t.after(() => fs.destroy());
  const inputs = { a: "skip\none", b: "skip\ntwo\n" };
  for (const [file, text] of Object.entries(inputs)) await writeFuseFile(fs, `/${file}`, new TextEncoder().encode(text));
  let stdout = "", stderr = "";
  const result = await createMoreCommand().execute({
    command: "more", args: ["-N", "+2", "a", "b"], cwd: "/", env: {}, fs,
    signal: new AbortController().signal, stdin: toByteSource(""),
    stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
    stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
  });
  assert.deepEqual({ ...result, stdout, stderr }, {
    exitCode: 0, stderr: "",
    stdout: "::::::::::::::\na\n::::::::::::::\n     2  one::::::::::::::\nb\n::::::::::::::\n     2  two\n",
  });
  for (const [file, text] of Object.entries(inputs)) assert.equal(new TextDecoder().decode(await readFuseFile(fs, `/${file}`)), text);
});
