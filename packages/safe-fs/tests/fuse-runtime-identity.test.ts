import assert from "node:assert/strict";
import { test } from "vitest";
import { createMemoryFuseFileSystem } from "../src/fs/memory/index.js";
import { createReadOnlyFuseFileSystem } from "../src/fs/readonly/index.js";
import { createQuotaFuseFileSystem } from "../src/fs/quota/index.js";
import { createMountFuseFileSystem } from "../src/fs/mount/index.js";
import { createOverlayFuseFileSystem } from "../src/fs/overlay/index.js";
import { createDeviceFuseFileSystem, scopeFuseFileSystem, getFuseRuntimeIdentity } from "../src/runtime-core.js";
import { getFuseRuntimeIdentity as publicIdentity } from "../src/index.js";
test("native invocation and device views preserve an opaque runtime owner", async () => {
    const core = createMemoryFuseFileSystem();
    const device = createDeviceFuseFileSystem(core);
    const scope = scopeFuseFileSystem(device, () => { }, new AbortController().signal);
    try {
        const identity = getFuseRuntimeIdentity(core);
        assert.equal(publicIdentity, getFuseRuntimeIdentity);
        assert.equal(getFuseRuntimeIdentity(core), identity);
        assert.equal(getFuseRuntimeIdentity(device), identity);
        assert.equal(getFuseRuntimeIdentity(scope), identity);
        assert.notEqual(identity, core);
        assert.notEqual(identity, core.root);
        assert.deepEqual(Reflect.ownKeys(identity), []);
    }
    finally {
        await scope.destroy();
        await device.destroy();
        await core.destroy();
    }
});
test("native runtime owners do not merge distinct filesystem policy views", async () => {
    const memory = createMemoryFuseFileSystem(), core = memory;
    const views = [createMemoryFuseFileSystem(), createReadOnlyFuseFileSystem(memory), createQuotaFuseFileSystem((memory), { maxBytes: 100 }), createMountFuseFileSystem([{ path: "/", core: memory, readOnly: false }]), createOverlayFuseFileSystem({ upper: memory, lower: createMemoryFuseFileSystem() })];
    try {
        const owners = [core, ...views].map(getFuseRuntimeIdentity);
        assert.equal(new Set(owners).size, owners.length);
    }
    finally {
        for (const view of views)
            await view.destroy();
        await core.destroy();
    }
});
test("copied tokens and forged attributes cannot claim another native runtime owner", async () => {
    const first = createMemoryFuseFileSystem(), other = createMemoryFuseFileSystem();
    const attrs = await first.getattr(first.root);
    other.getattr = async () => attrs;
    const copied = { ...first };
    const copyScope = scopeFuseFileSystem(copied, () => { }, new AbortController().signal);
    try {
        assert.notEqual(getFuseRuntimeIdentity(first), getFuseRuntimeIdentity(other));
        assert.notEqual(getFuseRuntimeIdentity(first), getFuseRuntimeIdentity(copied));
        assert.equal(getFuseRuntimeIdentity(copied), getFuseRuntimeIdentity(copyScope));
    }
    finally {
        await copyScope.destroy();
        await first.destroy();
        await other.destroy();
    }
});
