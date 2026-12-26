import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { toByteSource } from "safe-bash-contracts";
import { evalSyncFile } from "./index.js";
import { run } from "./helpers.js";

// Recorded file/libmagic 5.45 results: empty streams and regular files differ only in MIME type.
for (const [flags, emptyStdin, emptyFile, text] of [
  [["--mime-type"], "application/x-empty", "inode/x-empty", "text/plain"],
  [["--mime"], "application/x-empty; charset=binary", "inode/x-empty; charset=binary", "text/plain; charset=us-ascii"],
  [["--mime-encoding"], "binary", "binary", "us-ascii"],
  [[], "empty", "empty", "ASCII text"],
] as const) {
  const cases = [
    { input: "", names: ["-", "/empty"], expected: [emptyStdin, emptyFile] },
    { input: "hello\n", names: ["-", "-", "/text"], expected: [text, emptyStdin, text] },
    { input: "-\n", names: ["-f", "-"], expected: [emptyStdin] },
  ];

  test(`async file ${flags.join(" ")} distinguishes empty stdin from files`, async () => {
    const fs = createMemoryFuseFileSystem();
    try {
      await writeFuseFile(fs, "/empty", new Uint8Array());
      await writeFuseFile(fs, "/text", new TextEncoder().encode("hello\n"));
      for (const { input, names, expected } of cases) {
        const result = await run(["-b", ...flags, ...names], {}, { fs, stdin: toByteSource(input) });
        assert.equal(result.exitCode, 0);
        assert.equal(result.stderr, "");
        assert.equal(result.stdout, expected.join("\n") + "\n");
        assert.deepEqual(await readFuseFile(fs, "/empty"), new Uint8Array());
        assert.deepEqual(await readFuseFile(fs, "/text"), new TextEncoder().encode("hello\n"));
      }
    } finally { await fs.destroy(); }
  });

  test(`sync file ${flags.join(" ")} distinguishes empty stdin from files`, () => {
    for (const { input, names, expected } of cases) {
      assert.equal(evalSyncFile(new TextEncoder().encode(input), ["-b", ...flags, ...names],
        path => new TextEncoder().encode(path === "/empty" ? "" : "hello\n"), () => "file"),
      expected.join("\n") + "\n");
    }
  });
}
