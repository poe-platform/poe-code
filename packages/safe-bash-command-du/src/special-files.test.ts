import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { linkFusePath, mkdirFusePath, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { metadata, run, wrapped } from "./test-helpers.js";

for (const type of ["fifo", "socket"] as const) for (const allocatedBytes of [0n, 512n]) {
  test(`${type} operands with ${allocatedBytes} allocated bytes use metadata without opening or reading content`, async () => {
    const base = createMemoryFuseFileSystem();
    await writeFuseFile(base, "/special", new Uint8Array());
    let contentCalls = 0;
    const fs = wrapped(metadata(base, stat => ({ ...stat, type, size: allocatedBytes === 0n ? 0n : 19n, allocatedBytes })), {
      async open() { contentCalls++; throw new Error("must not open special files"); },
      async read() { contentCalls++; throw new Error("must not read special files"); },
    });
    try {
      for (const [args, stdout] of [
        [["--inodes"], "1\tspecial\n"],
        [["-b"], "0\tspecial\n"],
        [["--apparent-size", "-B1"], "0\tspecial\n"],
        [["-B1"], `${allocatedBytes}\tspecial\n`],
        [["--inodes", "-ac"], "1\tspecial\n1\ttotal\n"],
        [["-bac"], "0\tspecial\n0\ttotal\n"],
        [["-B1", "-ac"], `${allocatedBytes}\tspecial\n${allocatedBytes}\ttotal\n`],
      ] as const) {
        assert.deepEqual(await run([...args, "special"], {}, { fs }), { exitCode: 0, stdout, stderr: "" });
      }
      assert.equal(contentCalls, 0);
    } finally { await base.destroy(); }
  });
}

test("mixed directory totals count special identities once unless -l is requested", async () => {
  const base = createMemoryFuseFileSystem();
  await mkdirFusePath(base, "/tree");
  for (const name of ["fifo", "file", "socket"]) await writeFuseFile(base, `/tree/${name}`, new Uint8Array(3));
  await linkFusePath(base, "/tree/fifo", "/tree/fifo-link");
  let contentCalls = 0;
  const fs = wrapped(metadata(base, (stat, path) => {
    if (path.startsWith("/tree/fifo")) return { ...stat, type: "fifo", size: 19n, allocatedBytes: 512n };
    if (path === "/tree/socket") return { ...stat, type: "socket", size: 19n, allocatedBytes: 1024n };
    return { ...stat, allocatedBytes: 0n };
  }), {
    async open() { contentCalls++; throw new Error("must not open content"); },
    async read() { contentCalls++; throw new Error("must not read content"); },
  });
  try {
    for (const [args, stdout] of [
      [["--inodes", "-c"], "4\ttree\n4\ttotal\n"],
      [["-bc"], "3\ttree\n3\ttotal\n"],
      [["-B1", "-c"], "1536\ttree\n1536\ttotal\n"],
      [["--inodes", "-ac"], "1\ttree/fifo\n1\ttree/file\n1\ttree/socket\n4\ttree\n4\ttotal\n"],
      [["-bac"], "0\ttree/fifo\n3\ttree/file\n0\ttree/socket\n3\ttree\n3\ttotal\n"],
      [["-B1", "-ac"], "512\ttree/fifo\n0\ttree/file\n1024\ttree/socket\n1536\ttree\n1536\ttotal\n"],
      [["--inodes", "-acl"], "1\ttree/fifo\n1\ttree/fifo-link\n1\ttree/file\n1\ttree/socket\n5\ttree\n5\ttotal\n"],
      [["-bacl"], "0\ttree/fifo\n0\ttree/fifo-link\n3\ttree/file\n0\ttree/socket\n3\ttree\n3\ttotal\n"],
      [["-B1", "-acl"], "512\ttree/fifo\n512\ttree/fifo-link\n0\ttree/file\n1024\ttree/socket\n2048\ttree\n2048\ttotal\n"],
    ] as const) {
      assert.deepEqual(await run([...args, "tree"], {}, { fs }), { exitCode: 0, stdout, stderr: "" }, args.join(" "));
    }
    for (const limits of [{ maxEntries: 4 }, { maxDepth: 1 }, { maxMetadataBytes: 40 }, { maxOutputBytes: 10 }, { maxSteps: 40 }]) {
      const result = await run(["--inodes", "-ac", "/"], { limits }, { fs });
      assert.equal(result.exitCode, 1, JSON.stringify(limits));
      assert.ok(!result.stdout.includes("\ttotal\n"));
      if (limits.maxOutputBytes) assert.ok(Buffer.byteLength(result.stdout + result.stderr) <= limits.maxOutputBytes);
      else assert.ok(result.stderr.includes("limit exceeded"), result.stderr);
    }
    assert.equal(contentCalls, 0);
  } finally { await base.destroy(); }
});
