import assert from "node:assert/strict";
import { mock, test } from "node:test";
import { createMemoryFileSystem, createMountFileSystem, createOverlayFileSystem, createQuotaFuseFileSystem } from "@poe-code/safe-fs/core";
import { scopeFuseFileSystem, createDeviceFuseFileSystem, openFuseFile, writeFuseFile, statFusePath } from "@poe-code/safe-fs/runtime-core";
import { Shell } from "../../src/shell/index.js";
import { bindFileOutputBudget, openFileOutput } from "../../src/contracts/filesystem-output.js";
import { createMountFuseFileSystem } from "@poe-code/safe-fs/fs/mount";
import { basicCommands } from "../../src/commands/basic.js";

test("default shell permits noclobber output to /dev/null", async t => {
  const shell = new Shell({ fs: createMemoryFileSystem().fuse! });
  for (const command of basicCommands()) shell.commands.register(command);
  t.after(() => shell.dispose());
  const result = await shell.exec("set -C\necho hello > /dev/null\n");
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stdout, "");
  assert.equal(result.stderr, "");
});

for (const mounted of [false, true]) {
  test(`noclobber permits character devices and protects regular files: mounted=${mounted}`, async t => {
    const backing = createMemoryFileSystem();
    await backing.writeFile("/ordinary", new TextEncoder().encode("preserved"));
    await backing.symlink("/ordinary", "/file-link");
    await backing.symlink("/dev/null", "/null-link");
    const devices = createDeviceFuseFileSystem(backing.fuse!);
    const fs = mounted
      ? createMountFuseFileSystem([{ path: "/", core: devices, readOnly: false }])
      : devices;
    t.after(async () => { if (mounted) await fs.destroy(); await devices.destroy(); });
    const shell = new Shell({ fs, deviceView: "provided" });
    for (const command of basicCommands()) shell.commands.register(command);
    t.after(() => shell.dispose());
    for (const option of ["-C", "-o noclobber"]) {
      for (const path of mounted ? ["/dev/null", "/dev/zero"] : ["/dev/null", "/null-link"]) {
        const result = await shell.exec(`set ${option}\necho hello > ${path}\n`);
        assert.equal(result.exitCode, 0, result.stderr);
        assert.equal(result.stderr, "");
        assert.equal(result.stdout, "");
        assert.equal((await statFusePath(fs, path)).type, "character");
      }
      for (const path of ["/ordinary", "/file-link"]) {
        const result = await shell.exec(`set ${option}\necho replaced > ${path}\n`);
        assert.equal(result.exitCode, 1);
        assert.equal(result.stderr, `shell: line 2: ${path}: cannot overwrite existing file\n`);
        assert.equal(new TextDecoder().decode(await backing.readFile("/ordinary")), "preserved");
      }
    }
  });
}

for (const composition of ["plain", "mount", "nested mount", "overlay", "quota"] as const) {
  test(`noclobber protects final self symlinks: ${composition}`, async () => {
    const backing = createMemoryFileSystem();
    await backing.symlink("loop", "/loop");
    const fs = composition === "mount" ? createMountFileSystem({ root: createMemoryFileSystem(), mounts: { "/data": backing } })
      : composition === "nested mount" ? createMountFileSystem({ root: createMemoryFileSystem(), mounts: { "/data": createMountFileSystem({ root: backing }) } })
      : composition === "overlay" ? createOverlayFileSystem({ upper: createMemoryFileSystem(), lower: backing })
      : composition === "quota" ? createQuotaFuseFileSystem((backing).fuse!, { maxBytes: 100 }) : backing;
    const path = composition.includes("mount") ? "/data/loop" : "/loop";
    const shell = new Shell({ fs: fs.fuse! });
    try {
      const result = await shell.exec(`set -C; : >${path}`);
      assert.equal(result.exitCode, 1);
      assert.equal(result.stdout, "");
      assert.equal(result.stderr, `shell: line 1: ${path}: cannot overwrite existing file\n`);
      assert.equal(await backing.readlink("/loop"), "loop");
      assert.deepEqual(await backing.readdir("/"), [{ name: "loop", type: "symlink" }]);
    } finally { await shell.dispose(); }
  });
}

test("creation scopes preserve exclusive acquisition and default creation modes", async context => {
  const backing = createMemoryFileSystem();
  await backing.symlink("loop", "/loop");
  const devices = createDeviceFuseFileSystem(backing.fuse!);
  const fs = scopeFuseFileSystem(devices, () => {}, new AbortController().signal, { creationMask: 0o077 });
  context.after(async () => { await fs.destroy(); await devices.destroy(); });
  for (const flag of ["wx", "ax"] as const) {
    await assert.rejects(openFuseFile(fs, "/loop", { flag }), { code: "EEXIST" });
    await assert.rejects(writeFuseFile(fs, "/loop", Uint8Array.of(1), { flag }), { code: "EEXIST" });
  }
  await writeFuseFile(fs, "/new", Uint8Array.of(7), { flag: "wx" });
  assert.equal((await backing.stat("/new")).mode & 0o777, 0o600);
  assert.deepEqual(await backing.readFile("/new"), Uint8Array.of(7));
  await assert.rejects(openFuseFile(fs, "/missing/new", { flag: "wx" }), { code: "ENOENT" });
});

test("exclusive output admission retains cleanup", async () => {
  const backing = createMemoryFileSystem();
  await backing.symlink("loop", "/loop");
  const cleanups: (() => void | Promise<void>)[] = [];
  const context = { fs: backing.fuse!, signal: new AbortController().signal,
    registerCleanup: (cleanup: () => void | Promise<void>) => { cleanups.push(cleanup); } };
  bindFileOutputBudget(context, sink => sink, (_chunk, write) => write());
  await assert.rejects(openFileOutput(context, "/loop", { flag: "wx" }), { code: "EEXIST" });
  await Promise.all(cleanups.map(cleanup => cleanup()));
  assert.equal(await backing.readlink("/loop"), "loop");
});

for (const reason of [null, false, 0, "", Number.NaN]) {
  test(`exclusive output cancellation drains acquired descriptor exactly once: ${String(reason)}`, async () => {
    const backing = createMemoryFileSystem();
    const core = backing.fuse!;
    const controller = new AbortController();
    const cleanups: (() => void | Promise<void>)[] = [];
    const release = mock.fn(core.release);
    const fs = { ...core, release, async create(...args: Parameters<NonNullable<typeof core.create>>) {
      const acquired = await core.create!(...args);
      controller.abort(reason);
      return acquired;
    } };
    const context = { fs, signal: controller.signal, registerCleanup: (cleanup: () => void | Promise<void>) => { cleanups.push(cleanup); } };
    bindFileOutputBudget(context, sink => sink, (_chunk, write) => write());
    await assert.rejects(openFileOutput(context, "/new", { flag: "wx" }), error => Object.is(error, reason));
    const drained = await Promise.allSettled(cleanups.map(cleanup => cleanup()));
    for (const outcome of drained) if (outcome.status === "rejected") assert.ok(Object.is(outcome.reason, reason));
    assert.equal(release.mock.calls.length, 1);
    assert.deepEqual(await backing.readFile("/new"), new Uint8Array());
  });
}
for (const fixture of [
  { source: ": >/dev", stderr: "shell: line 1: /dev: Is a directory\n", exitCode: 1 },
  { source: "set -C; : >/dev", stderr: "shell: line 1: /dev: cannot overwrite existing file\n", exitCode: 1 },
  { source: ": >/dev/null", stderr: "", exitCode: 0 },
  { source: "set -C; : >/dev/null", stderr: "", exitCode: 0 },
  { source: ": >/dev/null/child", stderr: "shell: line 1: /dev/null/child: Not a directory\n", exitCode: 1 },
  { source: "set -C; : >/dev/null/child", stderr: "shell: line 1: /dev/null/child: Not a directory\n", exitCode: 1 },
]) {
  test(`source intent preserves actual device diagnostic ordering: ${fixture.source}`, async () => {
    const shell = new Shell({ fs: createMemoryFileSystem().fuse! });
    try {
      const result = await shell.exec(fixture.source);
      assert.deepEqual({ exitCode: result.exitCode, stdout: result.stdout, stderr: result.stderr }, { exitCode: fixture.exitCode, stdout: "", stderr: fixture.stderr });
    } finally { await shell.dispose(); }
  });
}
