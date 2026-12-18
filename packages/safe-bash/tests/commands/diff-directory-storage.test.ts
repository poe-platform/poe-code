import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { mkdirFusePath, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { diffCommands } from "../../src/commands/diff/index.js";
import { Shell } from "../../src/shell/index.js";

test("bundled recursive diff spills pending paths within shell memory admission", async t => {
  const fs = createMemoryFuseFileSystem();
  const shell = new Shell({ fs }).use(diffCommands());
  t.after(async () => { await shell.dispose(); await fs.destroy(); });
  const suffix = Array.from({ length: 3 }, () => "d".repeat(200)).join("/");
  for (const side of ["left", "right"]) {
    await mkdirFusePath(fs, `/${side}/${suffix}`, { recursive: true });
    for (let index = 0; index < 32; index++) await writeFuseFile(fs, `/${side}/${suffix}/${index}`, new TextEncoder().encode("same\n"));
  }
  let opened = 0, closed = 0;
  const handles = new Set<unknown>(), create = fs.createAnonymous!, release = fs.release;
  fs.createAnonymous = async (...args) => {
    const entry = await create(...args); handles.add(entry.fh); opened++; return entry;
  };
  t.mock.method(fs, "release", async (...args: Parameters<typeof release>) => {
    if (handles.delete(args[1])) closed++;
    return release(...args);
  });
  const result = await shell.exec(`diff -rq /left/${suffix} /right/${suffix}`, { limits: { maxMemoryBytes: 512 * 1024 } });
  assert.deepEqual([result.exitCode, result.stdout, result.stderr], [0, "", ""]);
  assert.ok(opened > 0, "pending paths must spill through the injected filesystem");
  assert.equal(opened, closed);
});
