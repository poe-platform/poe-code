import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { toByteSource } from "safe-bash-contracts";
import { createPagerCommand } from "./index.js";

// util-linux more(1): -p clears the screen; it takes no argument.
// Screen controls have no effect in this noninteractive pager.
for (const [name, args, expected] of [
  ["more", ["-p", "file.txt"], "first\n\n\nmatch\n"],
  ["more", ["-ps", "file.txt"], "first\n\nmatch\n"],
  ["more", ["-sp", "file.txt"], "first\n\nmatch\n"],
  ["more", ["-p"], "stdin\n"],
  ["more", ["+/match", "file.txt"], "match\n"],
  ["less", ["-p", "match", "file.txt"], "match\n"],
] satisfies ["more" | "less", string[], string][]) {
  test(`${name} ${args.join(" ")} preserves option operands`, async t => {
    const fs = createMemoryFuseFileSystem();
    t.after(() => fs.destroy());
    const input = new TextEncoder().encode("first\n\n\nmatch\n");
    await writeFuseFile(fs, "/file.txt", input);
    let stdout = "", stderr = "";
    const result = await createPagerCommand(name).execute({
      command: name, args, cwd: "/", env: {}, fs,
      signal: new AbortController().signal, stdin: toByteSource("stdin\n"),
      stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
    });
    assert.deepEqual({ ...result, stdout, stderr }, { exitCode: 0, stdout: (name === "more" && args.includes("file.txt") ? "::::::::::::::\nfile.txt\n::::::::::::::\n" : "") + expected, stderr: "" });
    assert.deepEqual(await readFuseFile(fs, "/file.txt"), input);
  });
}
