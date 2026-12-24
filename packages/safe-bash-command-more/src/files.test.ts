import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { toByteSource } from "safe-bash-contracts";
import { createMoreCommand } from "./index.js";

for (const [args, expected] of [
  [["a"], "::::::::::::::\na\n::::::::::::::\nskip\none"],
  [["-N", "+2", "a", "b"], "::::::::::::::\na\n::::::::::::::\n     2  one::::::::::::::\nb\n::::::::::::::\n     2  two\n"],
] satisfies [string[], string][]) {
  test(`more uses its published pager for filename banners: ${args.join(" ")}`, async t => {
    const fs = createMemoryFuseFileSystem();
    t.after(() => fs.destroy());
    const inputs = { a: "skip\none", b: "skip\ntwo\n" };
    for (const [file, text] of Object.entries(inputs)) await writeFuseFile(fs, `/${file}`, new TextEncoder().encode(text));
    let stdout = "", stderr = "";
    const result = await createMoreCommand().execute({
      command: "more", args, cwd: "/", env: {}, fs,
      signal: new AbortController().signal, stdin: toByteSource(""),
      stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
    });
    assert.deepEqual({ ...result, stdout, stderr }, {
      exitCode: 0, stderr: "",
      stdout: expected,
    });
    for (const [file, text] of Object.entries(inputs)) assert.equal(new TextDecoder().decode(await readFuseFile(fs, `/${file}`)), text);
});
}
