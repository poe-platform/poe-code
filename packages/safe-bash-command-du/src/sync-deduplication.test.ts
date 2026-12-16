import assert from "node:assert/strict";
import test from "node:test";
import { evalSyncDu, type SyncDuVfsNode } from "./index.js";

const nodes: Readonly<Record<string, SyncDuVfsNode>> = {
  "/tree": { type: "directory", size: 0, ino: 0, children: [
    { name: "a", type: "file", size: 3, ino: 1 },
    { name: "sub", type: "directory", size: 0, ino: 2 },
  ] },
  "/tree/a": { type: "file", size: 3, ino: 1 },
  "/tree/sub": { type: "directory", size: 0, ino: 2, children: [
    { name: "b", type: "file", size: 5, ino: 3 },
  ] },
  "/tree/sub/b": { type: "file", size: 5, ino: 3 },
};

// The same four-entry tree and expected output as the main walker's contract.
for (const [args, stdout] of [
  [["-bc", "tree", "tree"], "5\ttree/sub\n8\ttree\n8\ttotal\n"],
  [["-bc", "tree/sub", "tree"], "5\ttree/sub\n3\ttree\n8\ttotal\n"],
  [["--inodes", "-c", "tree", "tree"], "2\ttree/sub\n4\ttree\n4\ttotal\n"],
  [["--inodes", "-c", "tree/sub", "tree"], "2\ttree/sub\n2\ttree\n4\ttotal\n"],
] as const) {
  test(`synchronous du deduplicates directories: ${args.join(" ")}`, () => {
    const calls: string[] = [];
    const before = structuredClone(nodes);
    assert.equal(evalSyncDu(args, "/", {}, path => {
      calls.push(path);
      return nodes[path];
    }), stdout);
    assert.equal(calls.filter(path => path === "/tree/sub/b").length, 1);
    assert.deepEqual(nodes, before);
  });
}

for (const flag of ["-l", "--count-links"]) {
  test(`synchronous du preserves repeated traversal with ${flag}`, () => {
    assert.equal(evalSyncDu(["--inodes", "-c", flag, "tree", "tree"], "/", {}, path => nodes[path]),
      "2\ttree/sub\n4\ttree\n2\ttree/sub\n4\ttree\n8\ttotal\n");
  });
}

test("synchronous du keeps directories without identities independently countable", () => {
  assert.equal(evalSyncDu(["--inodes", "-c", "tree", "tree"], "/", {}, path => {
    const node = nodes[path];
    if (!node) return undefined;
    const { ino: ignoredInode, ...rest } = node;
    return rest;
  }), "2\ttree/sub\n4\ttree\n2\ttree/sub\n4\ttree\n8\ttotal\n");
});

test("synchronous du still deduplicates repeated files", () => {
  assert.equal(evalSyncDu(["-bc", "tree/a", "tree/a"], "/", {}, path => nodes[path]),
    "3\ttree/a\n3\ttotal\n");
});
