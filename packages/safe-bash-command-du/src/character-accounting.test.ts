import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { mkdirFusePath, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { metadata, run, wrapped } from "./test-helpers.js";

for (const [args, special, file, total] of [
  [["-b"], 0, 3, 3],
  [["--apparent-size", "-B1"], 0, 3, 3],
  [["--inodes"], 1, 1, 3],
  [["--inodes", "-b"], 1, 1, 3],
  [["-B1"], 19, 5, 31],
] as const) {
  test(`character device accounting with ${args.join(" ")} uses metadata only`, async () => {
    const base = createMemoryFuseFileSystem();
    await mkdirFusePath(base, "/tree");
    await writeFuseFile(base, "/tree/file", new Uint8Array(3));
    await writeFuseFile(base, "/tree/special", new Uint8Array());
    const fs = wrapped(metadata(base, (stat, path) => path === "/tree/special"
      ? { ...stat, type: "character", size: 19n, allocatedBytes: 19n }
      : { ...stat, allocatedBytes: stat.type === "directory" ? 7n : 5n }), {
      async open() { assert.fail("du must not open file contents"); },
      async read() { assert.fail("du must not read file contents"); },
    });
    try {
      assert.deepEqual(await run([...args, "tree/special"], {}, { fs }), {
        exitCode: 0, stdout: `${special}\ttree/special\n`, stderr: "",
      });
      assert.deepEqual(await run([...args, "-ac", "tree"], {}, { fs }), {
        exitCode: 0,
        stdout: `${file}\ttree/file\n${special}\ttree/special\n${total}\ttree\n${total}\ttotal\n`,
        stderr: "",
      });
    } finally { await base.destroy(); }
  });
}
