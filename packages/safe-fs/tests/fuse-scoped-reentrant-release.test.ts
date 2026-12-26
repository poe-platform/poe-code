import assert from "node:assert/strict";
import { setImmediate } from "node:timers/promises";
import { onTestFinished, test } from "vitest";
import type { FuseFileSystem } from "../src/contracts/fuse.js";
import { scopeFuseFileSystem } from "../src/fs/fuse-scoped.js";
import { readFuseFile, writeFuseFile } from "../src/fs/fuse-runtime.js";
import { createMemoryFuseFileSystem } from "../src/fs/memory/index.js";

for (const directory of [false, true]) {
    for (const fails of [false, true]) {
        test(`scoped callback awaits ${directory ? "releasedir" : "release"} and destroy drains cleanup: failure=${fails}`, async () => {
            const backing = createMemoryFuseFileSystem();
            onTestFinished(() => backing.destroy());
            const bytes = Uint8Array.of(1, 2, 3);
            await writeFuseFile(backing, "/file", bytes);
            const controller = new AbortController();
            const failure = new Error("backing retirement failed");
            let resume!: () => void;
            const cleanupGate = new Promise<void>(resolve => { resume = resolve; });
            onTestFinished(resume);
            let retirements = 0, charges = 0;
            const scoped = scopeFuseFileSystem({
                ...backing,
                async read(...args: Parameters<FuseFileSystem["read"]>) {
                    const before = charges;
                    const releasing = scoped.release(args[0], args[1], { discard: true });
                    const revoked = scoped.read(...args);
                    await assert.rejects(revoked, { code: "EBADF" });
                    await releasing;
                    assert.equal(charges, before + 1);
                    assert.equal(retirements, 0);
                    await assert.rejects(scoped.release(args[0], args[1]), { code: "EBADF" });
                    return backing.read(...args);
                },
                async readdir(...args: Parameters<FuseFileSystem["readdir"]>) {
                    const before = charges;
                    const releasing = scoped.releasedir(args[0], args[1]);
                    const revoked = scoped.readdir(...args);
                    await assert.rejects(revoked, { code: "EBADF" });
                    await releasing;
                    assert.equal(charges, before + 1);
                    assert.equal(retirements, 0);
                    await assert.rejects(scoped.releasedir(args[0], args[1]), { code: "EBADF" });
                    return backing.readdir(...args);
                },
                async release(...args: Parameters<FuseFileSystem["release"]>) {
                    retirements++;
                    assert.deepEqual(args[2], { discard: true });
                    await cleanupGate;
                    await backing.release(...args);
                    if (fails) throw failure;
                },
                async releasedir(...args: Parameters<FuseFileSystem["releasedir"]>) {
                    retirements++;
                    await cleanupGate;
                    await backing.releasedir(...args);
                    if (fails) throw failure;
                },
                async destroy() { assert.fail("scope must not destroy borrowed backing"); },
            }, () => { charges++; }, controller.signal);

            if (directory) {
                const dh = await scoped.opendir(scoped.root);
                assert.deepEqual(await scoped.readdir(scoped.root, dh, 0n, 10), {
                    entries: [{ name: new TextEncoder().encode("file"), type: "file", nextOffset: 1n }],
                    eof: true,
                });
            } else {
                const entry = await scoped.lookup(scoped.root, new TextEncoder().encode("file"));
                const fh = await scoped.open(entry.ino);
                await scoped.forget(entry.ino, 1);
                assert.deepEqual(await scoped.read(entry.ino, fh, 0n, bytes.length), bytes);
                await assert.rejects(scoped.getattr(entry.ino), { code: "EBADF" });
            }

            assert.equal(retirements, 1);
            controller.abort("cancelled after read");
            const beforeCleanup = charges;
            const closing = scoped.destroy();
            assert.equal(scoped.destroy(), closing);
            let settled = false;
            void closing.then(() => { settled = true; }, () => { settled = true; });
            await setImmediate();
            assert.equal(settled, false);
            resume();
            if (fails) await assert.rejects(closing, error => error === failure);
            else await closing;
            assert.equal(charges, beforeCleanup);
            assert.equal(retirements, 1);
            assert.deepEqual(await readFuseFile(backing, "/file"), bytes);
        });
    }
}
