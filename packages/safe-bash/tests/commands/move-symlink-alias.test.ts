import assert from "node:assert/strict";
import test from "node:test";
import { linkFusePath, mkdirFusePath, readFuseFile, readlinkFusePath, statFusePath, symlinkFusePath } from "@poe-code/safe-fs/runtime-core";
import { filesystemCommands } from "../../src/commands/filesystem.js";
import { MoveBudget, moveAcrossDevices } from "../../src/commands/move.js";
import { fixture, run } from "./helpers.js";

for (const flags of [[], ["-f"], ["-i"], ["-u"]]) for (const direct of [false, true])
for (const [source, referent] of [["link", "target"], ["sub/link", "../target"], ["link", "/work/target"]] as const) {
  test(`mv ${flags} preserves symlink referent: direct fallback=${direct}, referent=${referent}`, async () => {
    const fs = await fixture({ target: "PAYLOAD" });
    try {
      await mkdirFusePath(fs, "/work/sub");
      await linkFusePath(fs, "/work/target", "/work/keep");
      await symlinkFusePath(fs, referent, `/work/${source}`);
      const before = await statFusePath(fs, "/work/target", { followFinal: false });
      const sourceBefore = await statFusePath(fs, `/work/${source}`, { followFinal: false });
      const commands = filesystemCommands().filter(command => command.name === "mv");
      if (direct) commands[0] = { name: "mv", description: "Exercise cross-device move", async execute(context) {
        const moved = await moveAcrossDevices(context, `/work/${source}`, "/work/target", false, new MoveBudget(context.signal), flags.includes("-u"));
        assert.equal(moved, false);
        return { exitCode: 1 };
      } };
      const result = await run("mv", [...flags, source, "target"], { fs, commands, stdin: "y\n" });
      assert.equal(result.exitCode, 1, result.stderr);
      if (!direct) assert.equal(result.stderr, `mv: '${source}' and 'target' are the same file\n`);
      const after = await statFusePath(fs, "/work/target", { followFinal: false });
      assert.equal(after.type, "file");
      assert.equal(after.nlink, before.nlink);
      assert.deepEqual(after, before);
      assert.deepEqual(await statFusePath(fs, `/work/${source}`, { followFinal: false }), sourceBefore);
      assert.equal(Buffer.from(await readFuseFile(fs, "/work/target")).toString(), "PAYLOAD");
      assert.equal(await readlinkFusePath(fs, `/work/${source}`), referent);
    } finally { await fs.destroy(); }
  });
}

for (const direct of [false, true]) for (const referent of ["keep", "missing", "loop", "keep/child"]) {
  test(`mv allows distinct and unresolved symlink targets: direct fallback=${direct}, referent=${referent}`, async () => {
    const fs = await fixture({ target: "PAYLOAD" });
    try {
      await linkFusePath(fs, "/work/target", "/work/keep");
      await symlinkFusePath(fs, "loop", "/work/loop");
      await symlinkFusePath(fs, referent, "/work/link");
      const commands = filesystemCommands().filter(command => command.name === "mv");
      if (direct) commands[0] = { name: "mv", description: "Exercise cross-device move", async execute(context) {
        assert.equal(await moveAcrossDevices(context, "/work/link", "/work/target", false, new MoveBudget(context.signal)), true);
        return { exitCode: 0 };
      } };
      const result = await run("mv", ["link", "target"], { fs, commands });
      assert.deepEqual([result.exitCode, result.stderr], [0, ""]);
      assert.equal(await readlinkFusePath(fs, "/work/target"), referent);
      assert.equal(Buffer.from(await readFuseFile(fs, "/work/keep")).toString(), "PAYLOAD");
      await assert.rejects(statFusePath(fs, "/work/link", { followFinal: false }), { code: "ENOENT" });
    } finally { await fs.destroy(); }
  });
}

test("mv backup preserves the referent before moving its symlink", async () => {
  const fs = await fixture({ target: "PAYLOAD" });
  try {
    await symlinkFusePath(fs, "target", "/work/link");
    const commands = filesystemCommands().filter(command => command.name === "mv");
    const result = await run("mv", ["-b", "link", "target"], { fs, commands });
    assert.deepEqual([result.exitCode, result.stderr], [0, ""]);
    assert.equal(await readlinkFusePath(fs, "/work/target"), "target");
    assert.equal(Buffer.from(await readFuseFile(fs, "/work/target~")).toString(), "PAYLOAD");
  } finally { await fs.destroy(); }
});
