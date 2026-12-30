import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem, resolveFusePath, writeFuseFile } from "@poe-code/safe-fs/core";
import { run } from "./test-helpers.js";

for (const seekable of [false, true]) {
  for (const stdinFirst of [false, true]) {
    for (const initial of [0, 2]) test(`cmp preserves aliased stdin: seek=${seekable}, first=${stdinFirst}, initial=${initial}`, async () => {
      const fs = createMemoryFuseFileSystem();
      const bytes = Buffer.from("abcdef\n");
      await writeFuseFile(fs, "/left", bytes);
      const entry = await resolveFusePath(fs, "/left");
      let position = initial;
      try {
        const skip = 1;
        const args = stdinFirst ? ["-i1:" + (initial + skip), "-", "left"] : ["-i" + (initial + skip) + ":1", "left", "-"];
        assert.deepEqual(await run(["-s", "-n1", ...args], undefined, undefined, { fs,
          stdinInput: {
            stat: entry.attr,
            get position() { return position; },
            async read(maxBytes) {
              const value = bytes.subarray(position, position + maxBytes);
              position += value.length;
              return value.length ? { done: false, value } : { done: true, value: undefined };
            },
            ...(seekable ? { async seek(target: number) { position = target; } } : {}),
          },
        }), { exitCode: 0, stdout: "", stderr: "" });
        assert.equal(position, initial + skip);
      } finally { await entry.forget(); await fs.destroy(); }
    });
  }
}

for (const metadata of ["domain", "device", "inode", "missing-domain", "missing-device", "missing-inode"] as const) {
  test(`cmp does not infer stdin identity from ${metadata}`, async () => {
    const fs = createMemoryFuseFileSystem();
    await writeFuseFile(fs, "/left", Buffer.from("abcdef\n"));
    const entry = await resolveFusePath(fs, "/left");
    const stat = { ...entry.attr };
    if (metadata === "domain") stat.identityDomain = {};
    if (metadata === "device") stat.dev = stat.dev! + 1n;
    if (metadata === "inode") stat.ino = stat.ino! + 1n;
    if (metadata === "missing-domain") delete stat.identityDomain;
    if (metadata === "missing-device") delete stat.dev;
    if (metadata === "missing-inode") delete stat.ino;
    let reads = 0;
    try {
      assert.deepEqual(await run(["-s", "-n1", "left", "-"], undefined, undefined, { fs,
        stdinInput: { stat, position: 0, async read() { reads++; return { done: false, value: Buffer.from("z") }; } },
      }), { exitCode: 1, stdout: "", stderr: "" });
      assert.equal(reads, 1);
    } finally { await entry.forget(); await fs.destroy(); }
  });
}
