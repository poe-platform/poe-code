import assert from "node:assert/strict";
import test from "node:test";
import { Shell } from "../../src/shell/index.js";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { streamInspectionCommands } from "../../src/commands/stream-inspection/index.js";

test("bundled fold admits decimal-width work before reading stdin", async t => {
  const source = "fold -w" + "0".repeat(128) + "1";
  const limited = new Shell({ fs: createMemoryFuseFileSystem() })
    .use(streamInspectionCommands({ limits: { maxSteps: 2 } }));
  const sufficient = new Shell({ fs: createMemoryFuseFileSystem() })
    .use(streamInspectionCommands({ limits: { maxSteps: 1024 } }));
  t.after(async () => { await limited.dispose(); await sufficient.dispose(); });
  let pulled = false;
  const rejected = await limited.exec(source, {
    stdin: (async function* () { pulled = true; yield Uint8Array.of(97, 98); })(),
  });
  assert.equal(rejected.exitCode, 1);
  assert.match(rejected.stderr, /step limit exceeded/);
  assert.equal(rejected.stdout, "");
  assert.equal(pulled, false);
  const accepted = await sufficient.exec(source, { stdin: Uint8Array.of(97, 98) });
  assert.equal(accepted.exitCode, 0, accepted.stderr);
  assert.equal(accepted.stderr, "");
  assert.deepEqual(accepted.stdoutBytes, Uint8Array.of(97, 10, 98));
});
