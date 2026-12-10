import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "../../../src/fs/memory/index.js";
import { Shell } from "../../../src/shell/shell.js";
import { prCommands } from "../../../src/commands/pr/index.js";

for (const [flags, diagnostic] of [
  ["-250000 -w500000", "columns limit exceeded"],
  ["-w500000", "page width limit exceeded"],
] as const) test(`configured layout bounds reject tiny input: ${flags}`, async () => {
  const shell = new Shell({ fs: (createMemoryFuseFileSystem()), limits: { maxOutputBytes: 1024 } }).use(prCommands({ limits: { maxColumns: 256, maxPageWidth: 16_384 } }));
  try {
    const result = await shell.exec(`pr ${flags}`, { stdin: "a\n" });
    assert.equal(result.exitCode, 1);
    assert.equal(result.stdout, "");
    assert.ok(result.stderr.includes(diagnostic), result.stderr);
  } finally { await shell.dispose(); }
});

test("page output is admitted before constructing header padding", async () => {
  const shell = new Shell({ fs: (createMemoryFuseFileSystem()) }).use(prCommands({ limits: { maxOutputBytes: 64 } }));
  const original = String.prototype.repeat;
  let largest = 0;
  String.prototype.repeat = function (count) { largest = Math.max(largest, count); return original.call(this, count); };
  try {
    const result = await shell.exec("pr -w10000", { stdin: "a\n" });
    assert.equal(result.exitCode, 1);
    assert.ok(result.stderr.includes("output bytes limit exceeded"), result.stderr);
    assert.ok(largest < 64, `constructed padding of ${largest} bytes`);
  } finally { String.prototype.repeat = original; await shell.dispose(); }
});

test("configured buffer budget still bounds explicitly widened layouts", async () => {
  const shell = new Shell({ fs: (createMemoryFuseFileSystem()) }).use(prCommands({ limits: { maxPageWidth: Infinity, maxBufferedBytes: 8 * 1024 * 1024 } }));
  try {
    const result = await shell.exec("pr -w5000000", { stdin: "a\n" });
    assert.equal(result.exitCode, 1);
    assert.equal(result.stdout, "");
    assert.ok(result.stderr.includes("buffered bytes limit exceeded"), result.stderr);
  } finally { await shell.dispose(); }
});
