import { scopeFuseFileSystem } from "../src/fs/fuse-scoped.js";
import { readFuseDirectory } from "../src/fs/fuse-runtime.js";
import { statFusePath } from '../src/fs/fuse-runtime.js';
import assert from "node:assert/strict";
import { test } from "vitest";
import { createMemoryFuseFileSystem } from "../src/fs/memory/index.js";
const bytes = (value: string) => new TextEncoder().encode(value);
test("mkdir mode restoration survives cancellation and forgotten creation receipts", async () => {
    const memory = createMemoryFuseFileSystem(), fs = memory, controller = new AbortController();
    const created = await fs.mkdir!(fs.root, bytes("copy"), 0o750, { restoreMode: 0o550, signal: controller.signal });
    assert.ok(created.modeRestore);
    await fs.forget(created.ino, 1);
    controller.abort(false);
    await Promise.all([created.modeRestore.restore(), created.modeRestore.restore()]);
    assert.equal((await statFusePath(memory, "/copy")).mode! & 0o777, 0o550);
    await fs.destroy();
});
test("mkdir mode restoration follows its inode through rename and ignores a replacement", async () => {
    const memory = createMemoryFuseFileSystem(), fs = memory;
    const created = await fs.mkdir!(fs.root, bytes("copy"), 0o750, { restoreMode: 0o550 });
    assert.ok(created.modeRestore);
    await fs.rename!(fs.root, bytes("copy"), fs.root, bytes("moved"));
    await fs.mkdir!(fs.root, bytes("copy"), 0o700);
    await created.modeRestore.restore();
    assert.equal((await statFusePath(memory, "/moved")).mode! & 0o777, 0o550);
    assert.equal((await statFusePath(memory, "/copy")).mode! & 0o777, 0o700);
    await fs.destroy();
});
test("mkdir mode restoration preserves a foreign chmod and retires failed authority", async () => {
    const memory = createMemoryFuseFileSystem(), fs = memory;
    const created = await fs.mkdir!(fs.root, bytes("copy"), 0o750, { restoreMode: 0o550 });
    assert.ok(created.modeRestore);
    await fs.setattr!(created.ino, { mode: 0o700 });
    await assert.rejects(created.modeRestore.restore(), { code: "EAGAIN" });
    await assert.rejects(created.modeRestore.restore(), { code: "EAGAIN" });
    assert.equal((await statFusePath(memory, "/copy")).mode! & 0o777, 0o700);
    await fs.destroy();
});
test("mkdir mode restoration revalidates retained ancestor confinement", async () => {
    const memory = createMemoryFuseFileSystem(), fs = memory;
    const parent = await fs.mkdir!(fs.root, bytes("allowed"), 0o700);
    const created = await fs.mkdir!(parent.ino, bytes("copy"), 0o750, { restoreMode: 0o550,
        ancestors: [{ parent: fs.root, name: bytes("allowed"), ino: parent.ino }],
    });
    assert.ok(created.modeRestore);
    await fs.rename!(fs.root, bytes("allowed"), fs.root, bytes("moved"));
    await fs.mkdir!(fs.root, bytes("allowed"), 0o700);
    await assert.rejects(created.modeRestore.restore(), { code: "EAGAIN" });
    assert.equal((await statFusePath(memory, "/moved/copy")).mode! & 0o777, 0o750);
    await fs.destroy();
});
test("filesystem destruction restores all outstanding directory modes", async () => {
    const memory = createMemoryFuseFileSystem(), fs = scopeFuseFileSystem(memory, () => {}, new AbortController().signal);
    for (const name of ["first", "second"]) {
        const created = await fs.mkdir!(fs.root, bytes(name), 0o750, { restoreMode: 0o550 });
        assert.ok(created.modeRestore);
        await fs.forget(created.ino, 1);
    }
    await fs.destroy();
    for (const name of ["first", "second"])
        assert.equal((await statFusePath(memory, "/" + name)).mode! & 0o777, 0o550);
    await memory.destroy();
});
for (const restoreMode of [-1, 0o10000, 1.5, NaN])
    test(`mkdir rejects invalid restoration mode ${restoreMode} before creation`, async () => {
        const memory = createMemoryFuseFileSystem(), fs = memory;
        await assert.rejects(fs.mkdir!(fs.root, bytes("copy"), 0o750, { restoreMode }), { code: "EINVAL" });
        assert.deepEqual(await readFuseDirectory(memory, "/"), []);
        await fs.destroy();
    });
test("filesystem destruction drains remaining restorations after a conflict", async () => {
    const memory = createMemoryFuseFileSystem(), fs = scopeFuseFileSystem(memory, () => {}, new AbortController().signal);
    const changed = await fs.mkdir!(fs.root, bytes("changed"), 0o750, { restoreMode: 0o550 });
    const untouched = await fs.mkdir!(fs.root, bytes("untouched"), 0o750, { restoreMode: 0o550 });
    assert.ok(changed.modeRestore);
    assert.ok(untouched.modeRestore);
    await fs.setattr!(changed.ino, { mode: 0o711 });
    await assert.rejects(fs.destroy(), { code: "EAGAIN" });
    assert.equal((await statFusePath(memory, "/changed")).mode! & 0o777, 0o711);
    assert.equal((await statFusePath(memory, "/untouched")).mode! & 0o777, 0o550);
    await memory.destroy();
});
