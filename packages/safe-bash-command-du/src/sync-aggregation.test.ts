import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { mkdirFusePath, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { evalSyncDu, type SyncDuVfsNode } from "./index.js";
import { metadata, run } from "./test-helpers.js";

// Both execution paths follow the main walker's exact totals and threshold contract.
for (const [size, args, stdout] of [
  [Number.MAX_SAFE_INTEGER, ["-bc", "tree"], "9007199254740993\ttree\n9007199254740993\ttotal\n"],
  [Number.MAX_SAFE_INTEGER, ["-bcS", "tree"], "9007199254740993\ttree\n9007199254740993\ttotal\n"],
  [Number.MAX_SAFE_INTEGER, ["-bc", "tree/a", "tree/b"], "9007199254740991\ttree/a\n2\ttree/b\n9007199254740993\ttotal\n"],
  [Number.MAX_SAFE_INTEGER, ["-bc", "-B2", "tree"], "4503599627370497\ttree\n4503599627370497\ttotal\n"],
  [6, ["-bc", "-t100", "tree"], "8\ttotal\n"],
  [6, ["-bc", "-t8", "tree"], "8\ttree\n8\ttotal\n"],
  [6, ["-bc", "-t-7", "tree"], "8\ttotal\n"],
  [6, ["-bc", "-t-8", "tree"], "8\ttree\n8\ttotal\n"],
  [6, ["-bc", "-t8", "tree/a", "tree/b"], "8\ttotal\n"],
  [6, ["--inodes", "-c", "-t4", "tree"], "3\ttotal\n"],
  [6, ["--inodes", "-c", "-t3", "tree"], "3\ttree\n3\ttotal\n"],
] as const) {
  test(`du aggregation contract: size=${size} ${args.join(" ")}`, async () => {
    const nodes: Readonly<Record<string, SyncDuVfsNode>> = {
      "/tree": { type: "directory", size: 0, children: [
        { name: "a", type: "file", size },
        { name: "b", type: "file", size: 2 },
      ] },
      "/tree/a": { type: "file", size },
      "/tree/b": { type: "file", size: 2 },
    };
    const base = createMemoryFuseFileSystem();
    await mkdirFusePath(base, "/tree");
    await writeFuseFile(base, "/tree/a", new Uint8Array());
    await writeFuseFile(base, "/tree/b", new Uint8Array());
    const fs = metadata(base, (stat, path) => ({ ...stat, size: BigInt(nodes[path]?.size ?? 0) }));
    assert.deepEqual(await run(args, {}, { fs }), { exitCode: 0, stdout, stderr: "" });

    const before = structuredClone(nodes);
    const calls: string[] = [];
    const result = evalSyncDu(args, "/", {}, path => {
      calls.push(path);
      return nodes[path];
    });
    assert.deepEqual(nodes, before);
    assert.deepEqual(calls, args.some(arg => arg === "tree") ? ["/tree", "/tree/a", "/tree/b"] : ["/tree/a", "/tree/b"]);
    assert.equal(result, stdout);
  });
}
