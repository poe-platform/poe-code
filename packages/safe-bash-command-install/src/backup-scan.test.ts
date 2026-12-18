import assert from "node:assert/strict";
import test from "node:test";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { registerYieldCheckpoint } from "safe-bash-contracts/yield";
import { run, seed } from "./test-helpers.js";

for (const nameBytes of [1, 256]) {
  test(`backup scan cancels at its first checkpoint with ${nameBytes}-byte names`, async t => {
    const fs = await seed();
    t.after(() => fs.destroy());
    await writeFuseFile(fs, "/target", Uint8Array.of(9));
    const controller = new AbortController(), reason = new Error("cancel backup scan");
    let entries = 0, releases = 0, checkpoints = 0, mutations = 0;
    const name = new Uint8Array(nameBytes).fill(120);
    const tracked = { ...fs,
      async readdir(...args: Parameters<typeof fs.readdir>) {
        assert.equal(args[4]?.signal, controller.signal);
        entries++;
        return { entries: [{ name, type: "file" as const, nextOffset: BigInt(entries) }], eof: entries === 2048 };
      },
      async releasedir(...args: Parameters<typeof fs.releasedir>) { releases++; await fs.releasedir(...args); },
      async rename(...args: Parameters<NonNullable<typeof fs.rename>>) { mutations++; await fs.rename!(...args); },
      async create(...args: Parameters<NonNullable<typeof fs.create>>) { mutations++; return fs.create!(...args); },
    };
    registerYieldCheckpoint(controller.signal, () => { checkpoints++; controller.abort(reason); });
    await assert.rejects(run(["--backup=numbered", "/source", "/target"], tracked, {}, { signal: controller.signal }), error => error === reason);
    assert.equal(checkpoints, 1);
    assert.equal(entries, nameBytes === 1 ? 1024 : 256);
    assert.equal(releases, 1, "cancellation must return the directory iterator");
    assert.equal(mutations, 0);
    assert.deepEqual(await readFuseFile(fs, "/target"), Uint8Array.of(9));
  });
}

for (const scenario of [
  { backup: "simple", names: ["target.~7~"], target: "target~", scans: false },
  { backup: "existing", names: ["target.~0~", "target.~09~", "target.~x~", "target.~2~junk"], target: "target~", scans: true },
  { backup: "numbered", names: ["target.~0~", "target.~09~", "target.~~"], target: "target.~1~", scans: true },
  { backup: "existing", names: ["target.~7~", "target.~2~", "target.~099~", "other.~99~", "target.~8x~"], target: "target.~8~", scans: true },
  { backup: "numbered", names: ["target.~9007199254740993~", "target.~2~"], target: "target.~9007199254740994~", scans: true },
]) {
  test(`${scenario.backup} backup selects ${scenario.target}`, async t => {
    const fs = await seed();
    t.after(() => fs.destroy());
    await writeFuseFile(fs, "/target", Uint8Array.of(9));
    for (const name of scenario.names) await writeFuseFile(fs, `/${name}`, Uint8Array.of(8));
    let scans = 0;
    const tracked = { ...fs, async readdir(...args: Parameters<typeof fs.readdir>) {
      scans++;
      return fs.readdir(...args);
    } };
    assert.deepEqual(await run([`--backup=${scenario.backup}`, "/source", "/target"], tracked), { exitCode: 0, stdout: "", stderr: "" });
    assert.equal(scans > 0, scenario.scans);
    assert.deepEqual(await readFuseFile(fs, `/${scenario.target}`), Uint8Array.of(9));
    assert.deepEqual(await readFuseFile(fs, "/target"), await readFuseFile(fs, "/source"));
    for (const name of scenario.names) assert.deepEqual(await readFuseFile(fs, `/${name}`), Uint8Array.of(8));
  });
}
