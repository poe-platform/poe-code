import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem, mkdirFusePath, writeFuseFile } from "@poe-code/safe-fs";
import { toByteSource } from "safe-bash-contracts";
import { createLsCommand } from "./index.js";

// The package's output budget covers the complete UTF-8 listing, including
// formatting and directory headers. Reject the whole write that would exceed it.
for (const [args, expected, prefix, failureCode = 1] of [
  [["a", "é"], "a\né\n", "a\n"],
  [["--show-control-chars", "a", "é"], "a\né\n", "a\n"],
  [["-Q", "a", "é"], '"a"\n"é"\n', '"a"\n'],
  [["-m", "a", "é"], "a, é\n", ""],
  [["-C", "a", "é"], "a  é\n", ""],
  [["-x", "a", "é"], "a  é\n", ""],
  [["-m", "-w2", "a", "é"], "a,\né\n", "a,\n"],
  [["-l", "--time-style=+Y", "a"], "-rw-rw-rw- 1 0 0 0 Y a\n", ""],
  [["-n", "--author", "--time-style=+Y", "a"], "-rw-rw-rw- 1 0 0 0 0 Y a\n", ""],
  [["-l", "--time-style=+Y", "d"], "total ?\n-rw-rw-rw- 1 0 0 0 Y b\n", "total ?\n", 2],
  [["d", "e"], "d:\nb\n\ne:\nc\n", "d:\nb\n\ne:\n", 2],
  [["-R", "d"], "d:\nb\n", "d:\n", 2],
  [["--zero", "-R", "d"], "d:\nb\0", "d:\n", 2],
  [["--zero", "d", "e"], "d:\nb\0\ne:\nc\0", "d:\nb\0\ne:\n", 2],
  [["-R", "."], ".:\na\nd\ne\né\n\n./d:\nb\n\n./e:\nc\n", ".:\na\nd\ne\né\n\n./d:\nb\n\n./e:\n"],
] as const) {
  test(`ls ${args.join(" ")} accounts for aggregate output bytes`, async () => {
    const fs = createMemoryFuseFileSystem();
    await mkdirFusePath(fs, "/d");
    await mkdirFusePath(fs, "/e");
    for (const path of ["/a", "/é", "/d/b", "/e/c"]) await writeFuseFile(fs, path, new Uint8Array());
    let opened = 0, released = 0;
    const opendir = fs.opendir, releasedir = fs.releasedir;
    fs.opendir = async (...args) => { opened++; return opendir(...args); };
    fs.releasedir = async (...args) => { released++; return releasedir(...args); };
    const size = new TextEncoder().encode(expected).length;
    for (const maxOutputBytes of [size - 1, size, Infinity]) {
      const command = createLsCommand({ limits: { maxOutputBytes } });
      // Reusing a command must start a fresh budget for each execution.
      for (let attempt = 0; attempt < 2; attempt++) {
        let stdout = "", stderr = "";
        const result = await command.execute({
          command: "ls", args: [...args], fs, cwd: "/", env: { TZ: "UTC", LC_ALL: "C.UTF-8" },
          stdin: toByteSource(""), signal: new AbortController().signal,
          stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
          stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
        });
        const limited = maxOutputBytes < size;
        assert.equal(result.exitCode, limited ? failureCode : 0);
        assert.equal(stdout, limited ? prefix : expected);
        if (limited) assert.ok(stderr.includes("ls output limit exceeded"), stderr);
        else assert.equal(stderr, "");
        assert.ok(new TextEncoder().encode(stdout).length <= maxOutputBytes);
        assert.equal(released, opened, "directory handles released when the output budget is exhausted");
      }
    }
  });
}
