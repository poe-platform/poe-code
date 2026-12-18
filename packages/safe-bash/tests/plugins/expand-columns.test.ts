import assert from "node:assert/strict";
import test from "node:test";
import { Shell } from "../../src/shell/index.js";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { expandCommands } from "../../src/commands/expand/index.js";

// Integration controls for the pinned package; the width matrix lives with expand.
test("published expand counts Unicode columns and preserves original bytes through Shell", async t => {
  const shell = new Shell({ fs: createMemoryFuseFileSystem() }).use(expandCommands());
  t.after(() => shell.dispose());
  const result = await shell.exec("LC_ALL=C.UTF-8 expand", {
    stdin: Buffer.from([0xc3, 0xa9, 9, 88, 10, 0, 9, 88, 10, 0xef, 0xbb, 0xbf, 0xff, 9, 88]),
  });
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stderr, "");
  assert.deepEqual(Buffer.from(result.stdoutBytes), Buffer.concat([
    Buffer.from("é       X\n\0        X\n\ufeff"),
    Buffer.from([0xff]), Buffer.from("       X"),
  ]));
  const bytes = await shell.exec("LC_ALL=C expand -t4", { stdin: "é\tX" });
  assert.equal(bytes.exitCode, 0, bytes.stderr);
  assert.equal(bytes.stdout, "é  X");
  assert.equal(bytes.stderr, "");
});

test("published expand enforces its output cap through the plugin", async t => {
  const shell = new Shell({ fs: createMemoryFuseFileSystem() })
    .use(expandCommands({ limits: { maxOutputBytes: 8 } }));
  t.after(() => shell.dispose());
  const result = await shell.exec("LC_ALL=C.UTF-8 expand", { stdin: "é\tX" });
  assert.equal(result.exitCode, 1);
  assert.equal(result.stdout, "");
  assert.ok(result.stderr.includes("output limit exceeded"), result.stderr);
});
