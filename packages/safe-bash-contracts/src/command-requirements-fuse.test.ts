import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { assertCommandRequirements, evaluateCommandSupport, type CommandFileSystemRequirement } from "./command-requirements.js";
import type { FileSystemFactory } from "./filesystem.js";

const requirements: readonly CommandFileSystemRequirement[] = [
  { id: "stdin", description: "Read standard input", operations: [] },
  { id: "file", description: "Read a retained file", operations: ["lookup", "open", "read", "release"] },
  { id: "output", description: "Publish file output", operations: ["publish"], mutates: true },
];

test("plugin filesystem factories return the same inode core supplied by the host", async () => {
  const fs = createMemoryFuseFileSystem();
  const factory: FileSystemFactory = options => {
    assert.deepEqual(options, { root: "/work" });
    return fs;
  };
  assert.equal(await factory({ root: "/work" }), fs);
});

test("FUSE command requirements inspect operation availability without performing filesystem work", () => {
  const fs = createMemoryFuseFileSystem();
  const support = evaluateCommandSupport({ filesystemRequirements: requirements }, fs);
  assert.equal(support.status, "partial");
  assert.equal(support.modes[0]!.status, "supported");
  assert.equal(support.modes[1]!.status, "unknown");
  assert.deepEqual(support.modes[1]!.unknown, ["lookup", "open", "read", "release"]);
  assert.deepEqual(evaluateCommandSupport({ filesystemRequirements: [] }, fs), {
    declared: true, status: "supported", modes: [],
  });
  assert.equal(evaluateCommandSupport({}, fs).declared, false);
});

test("missing optional FUSE operations are unsupported and rejected at admission", () => {
  const fs = createMemoryFuseFileSystem();
  const restricted = { ...fs };
  Reflect.deleteProperty(restricted, "publish");
  const support = evaluateCommandSupport({ filesystemRequirements: requirements }, restricted);
  assert.equal(support.modes[2]!.status, "unsupported");
  assert.deepEqual(support.modes[2]!.missing, ["publish"]);
  assert.throws(() => assertCommandRequirements({ fs: restricted, command: "example", signal: new AbortController().signal },
    requirements, ["output"]), { code: "ENOTSUP" });
});

test("FUSE admission preserves deferred inode-specific denial and cancellation", () => {
  const fs = createMemoryFuseFileSystem();
  let calls = 0;
  const restricted = { ...fs, publish: async () => { calls++; throw Object.assign(new Error("read-only mount"), { code: "EROFS" }); } };
  const context = { fs: restricted, command: "example", signal: new AbortController().signal };
  assert.doesNotThrow(() => assertCommandRequirements(context, requirements, ["output"]));
  assert.equal(calls, 0);
  const controller = new AbortController();
  const reason = new Error("cancelled");
  controller.abort(reason);
  assert.throws(() => assertCommandRequirements({ ...context, signal: controller.signal }, requirements, ["stdin"]), error => error === reason);
  assert.throws(() => assertCommandRequirements(context, requirements, ["missing"]), /Unknown filesystem requirement mode/);
});

test("alternative operation groups admit a complete group and reject only when every group lacks an operation", () => {
  const fs = createMemoryFuseFileSystem();
  const alternatives: readonly CommandFileSystemRequirement[] = [
    { id: "output", description: "Write an output", operations: [], anyOf: [["publish"], ["create", "write"]] },
  ];
  const signal = new AbortController().signal;
  const available = { ...fs };
  Reflect.deleteProperty(available, "publish");
  assert.doesNotThrow(() => assertCommandRequirements({ fs: available, command: "example", signal }, alternatives, ["output"]));
  const unavailable = { ...available };
  Reflect.deleteProperty(unavailable, "write");
  const support = evaluateCommandSupport({ filesystemRequirements: alternatives }, unavailable);
  assert.equal(support.status, "unsupported");
  assert.deepEqual(support.modes[0]!.missing, ["publish", "write"]);
});
