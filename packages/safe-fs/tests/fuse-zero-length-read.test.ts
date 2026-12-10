import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "vitest";
import { createMemoryFuseFileSystem } from "../src/fs/memory/index.js";
import { createMountFuseFileSystem } from "../src/fs/mount/index.js";
import { createOverlayFuseFileSystem } from "../src/fs/overlay/index.js";
import { createQuotaFuseFileSystem } from "../src/fs/quota/index.js";

const bytes = (value: string) => new TextEncoder().encode(value);

for (const wrapper of ["memory", "mount", "quota", "overlay"] as const) {
    for (const operation of ["zero-length", "nonzero", "invalid"] as const) {
        test(`${wrapper} ${operation} reads preserve metadata and validation semantics`, async () => {
            const backing = createMemoryFuseFileSystem();
            const lower = createMemoryFuseFileSystem();
            const fs = wrapper === "mount" ? createMountFuseFileSystem([{ path: "/", core: backing, readOnly: false }])
                : wrapper === "quota" ? createQuotaFuseFileSystem(backing, { maxBytes: 1024 })
                    : wrapper === "overlay" ? createOverlayFuseFileSystem({ upper: backing, lower }) : backing;
            try {
                const file = await fs.create!(fs.root, bytes("file"), { flag: "wx", access: "readwrite" });
                await fs.write!(file.ino, file.fh, 0n, bytes("abc"));
                await fs.setattr!(file.ino, { atimeNs: 1_000_000_000n, mtimeNs: 2_000_000_000n }, file.fh);
                const before = await fs.getattr(file.ino, file.fh);
                assert.ok(before.atimeNs !== undefined);
                if (operation === "zero-length") {
                    for (const offset of [0n, 1n, 3n, 100n, 9007199254740993n]) {
                        assert.deepEqual(await fs.read(file.ino, file.fh, offset, 0), new Uint8Array());
                        assert.deepEqual(await fs.getattr(file.ino, file.fh), before);
                    }
                } else if (operation === "nonzero") {
                    for (const offset of [0n, 3n, 100n]) {
                        await fs.setattr!(file.ino, { atimeNs: before.atimeNs }, file.fh);
                        const original = await fs.getattr(file.ino, file.fh);
                        assert.deepEqual(await fs.read(file.ino, file.fh, offset, 1), bytes(offset === 0n ? "a" : ""));
                        const after = await fs.getattr(file.ino, file.fh);
                        assert.ok(after.atimeNs !== undefined && original.atimeNs !== undefined);
                        assert.ok(after.atimeNs > original.atimeNs);
                        assert.deepEqual(after, { ...original, atimeNs: after.atimeNs });
                    }
                } else {
                    await assert.rejects(fs.read(fs.root, file.fh, 0n, 0), { code: "EBADF" });
                    await assert.rejects(fs.read(file.ino, file.fh, -1n, 0), { code: "EINVAL" });
                    const writer = await fs.open(file.ino, { access: "write" });
                    await assert.rejects(fs.read(file.ino, writer, 0n, 0), { code: "EBADF" });
                    await fs.release(file.ino, writer);
                    await assert.rejects(fs.read(file.ino, writer, 0n, 0), { code: "EBADF" });
                    const directory = await fs.open(fs.root);
                    await assert.rejects(fs.read(fs.root, directory, 0n, 0), { code: "EISDIR" });
                    await fs.release(fs.root, directory);
                    const reason = new Error("cancelled");
                    await assert.rejects(fs.read(file.ino, file.fh, 0n, 0, { signal: AbortSignal.abort(reason) }), error => error === reason);
                    assert.deepEqual(await fs.getattr(file.ino, file.fh), before);
                }
                await fs.release(file.ino, file.fh);
                await fs.forget(file.ino, 1);
            } finally {
                await fs.destroy();
                await backing.destroy();
                await lower.destroy();
            }
        });
    }
}

for (const snapshot of [false, true]) {
    for (const unlinked of [false, true]) {
        test(`shared read atime fixtures: snapshot=${snapshot}, unlinked=${unlinked}`, async () => {
            const fs = createMemoryFuseFileSystem();
            try {
                const file = await fs.create!(fs.root, bytes("file"), { flag: "wx", access: "readwrite" });
                await fs.write!(file.ino, file.fh, 0n, bytes("abc"));
                const fh = snapshot ? await fs.openSnapshot!(file.ino) : await fs.open(file.ino);
                await fs.release(file.ino, file.fh);
                if (unlinked) await fs.unlink!(fs.root, bytes("file"));
                const rows = readFileSync(new URL("../../safe-bash-rust/tests/fixtures/fuse-read-atime.tsv", import.meta.url), "utf8").trimEnd().split("\n");
                for (const row of rows) {
                    const [offset, size, expected, atime] = row.split("\t");
                    await fs.setattr!(file.ino, { atimeNs: 1_000_000_000n });
                    // Snapshot getattr returns frozen metadata; inspect the backing inode instead.
                    const before = await fs.getattr(file.ino);
                    assert.equal(before.nlink, unlinked ? 0n : 1n);
                    assert.deepEqual(await fs.read(file.ino, fh, BigInt(offset!), Number(size)), bytes(expected!), row);
                    const after = await fs.getattr(file.ino);
                    if (atime === "updated") {
                        assert.ok(after.atimeNs! > before.atimeNs!, row);
                        assert.deepEqual(after, { ...before, atimeNs: after.atimeNs }, row);
                    } else assert.deepEqual(after, before, row);
                }
                const before = await fs.getattr(file.ino);
                await assert.rejects(fs.read(fs.root, fh, 0n, 0), { code: "EBADF" });
                await assert.rejects(fs.read(file.ino, fh, 1n << 63n, 0), { code: "EINVAL" });
                const reason = new Error("cancelled");
                await assert.rejects(fs.read(file.ino, fh, 0n, 0, { signal: AbortSignal.abort(reason) }), error => error === reason);
                await fs.release(file.ino, fh);
                await assert.rejects(fs.read(file.ino, fh, 0n, 0), { code: "EBADF" });
                assert.deepEqual(await fs.getattr(file.ino), before);
                await fs.forget(file.ino, 1);
            } finally { await fs.destroy(); }
        });
    }
}
