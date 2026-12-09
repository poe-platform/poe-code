import { mkdirFusePath, setattrFusePath, renameFusePath } from '../src/fs/fuse-path-mutations.js';
import { writeFuseFile, readFuseFile, statFusePath, readFuseDirectory } from '../src/fs/fuse-runtime.js';
import { expect, test, vi } from "vitest";
import { createMemoryFuseFileSystem } from "../src/fs/memory/index.js";
import { createMountFuseFileSystem } from "../src/fs/mount/index.js";
import type { FuseFileSystem } from "../src/contracts/index.js";
import { Shell } from "../../safe-bash/src/index.js";
import { diffPatchCommands } from "../../safe-bash/src/commands/diff-patch/index.js";

const bytes = (text: string) => new TextEncoder().encode(text);
const change = "--- target\n+++ target\n@@ -1 +1 @@\n-old\n+new\n";
async function fixture(mounted: boolean) {
  const backend = createMemoryFuseFileSystem();
  const fs: FuseFileSystem = mounted ? createMountFuseFileSystem([{path: "/", core: createMemoryFuseFileSystem(), readOnly: false}, {path: "/work", core: backend, readOnly: false}]) : backend;
  await mkdirFusePath(fs, "/work", { recursive: true });
  await writeFuseFile(fs, "/work/target", bytes("old\n"));
  await setattrFusePath(fs, "/work/target", {mode: 0o751});
  await writeFuseFile(fs, "/work/new", bytes("new\n"));
  await writeFuseFile(fs, "/work/change", bytes(change));
  const shell = new Shell({ fs: fs }).use(diffPatchCommands());
  return { fs, backend, core: backend, shell, root: mounted ? "" : "/work" };
}
for (const mounted of [false, true]) {
  for (const piped of [false, true]) test(`${mounted ? "mounted" : "direct"} native patch ${piped ? "pipeline" : "input"} preserves mode and reverses`, async () => {
    const { fs, shell } = await fixture(mounted);
    try {
      const result = await shell.exec(piped ? "diff -u --label target --label target target new | patch" : "patch -i change", { cwd: "/work" });
      expect(result.exitCode, result.stderr).toBe(0);
      expect(await readFuseFile(fs, "/work/target")).toEqual(bytes("new\n"));
      expect((await statFusePath(fs, "/work/target", { followFinal: false })).mode! & 0o777).toBe(0o751);
      const reversed = await shell.exec("patch -R -i change", { cwd: "/work" });
      expect(reversed.exitCode, reversed.stderr).toBe(0);
      expect(await readFuseFile(fs, "/work/target")).toEqual(bytes("old\n"));
      expect((await readFuseDirectory(fs, "/work")).map(entry => new TextDecoder().decode(entry.name)).sort()).toEqual(["change", "new", "target"]);
    } finally { await shell.dispose(); }
  });
  test(`${mounted ? "mounted" : "direct"} native patch creates nested paths and deletes them on reverse`, async () => {
    const { fs, shell } = await fixture(mounted);
    await writeFuseFile(fs, "/work/change", bytes("--- /dev/null\n+++ tree/child\n@@ -0,0 +1 @@\n+created\n"));
    try {
      const created = await shell.exec("patch -p0 -i change", { cwd: "/work" });
      expect(created.exitCode, created.stderr).toBe(0);
      expect(await readFuseFile(fs, "/work/tree/child")).toEqual(bytes("created\n"));
      const removed = await shell.exec("patch -p0 -R -i change", { cwd: "/work" });
      expect(removed.exitCode, removed.stderr).toBe(0);
      await expect(statFusePath(fs, "/work/tree/child", { followFinal: false })).rejects.toMatchObject({ code: "ENOENT" });
    } finally { await shell.dispose(); }
  });
}
for (const conflict of ["target", "ancestor", "failure", "cancel"] as const) test(`native patch handles ${conflict} before publication`, async () => {
  const { fs, backend, core, shell, root } = await fixture(false);
  const original = core.publish!.bind(core);
  const controller = new AbortController();
  vi.spyOn(core, "publish").mockImplementation(async (...args) => {
    if (conflict === "target") await writeFuseFile(backend, `${root}/target`, bytes("foreign\n"));
    if (conflict === "ancestor") {
      await renameFusePath(backend, root, `${root}-saved`);
      await mkdirFusePath(backend, root);
      await writeFuseFile(backend, `${root}/target`, bytes("foreign\n"));
    }
    if (conflict === "cancel") controller.abort(new Error("cancelled"));
    return original(...args);
  });
  if (conflict === "failure") vi.mocked(core.publish!).mockRejectedValue(new Error("publication failed"));
  try {
    const result = await shell.exec("patch -i change", { cwd: "/work", signal: controller.signal }).catch(error => error);
    expect(core.publish).toHaveBeenCalled();
    expect(result.exitCode).not.toBe(0);
    expect(await readFuseFile(fs, "/work/target")).toEqual(bytes(conflict === "target" || conflict === "ancestor" ? "foreign\n" : "old\n"));
    if (conflict !== "ancestor") expect((await readFuseDirectory(fs, "/work")).some(entry => new TextDecoder().decode(entry.name).startsWith(".patch-"))).toBe(false);
    else expect(await readFuseFile(backend, `${root}-saved/target`)).toEqual(bytes("old\n"));
  } finally { await shell.dispose(); }
});

test("native patch preserves UTF-8 bytes and missing final newlines", async () => {
  const { fs, shell } = await fixture(false);
  await writeFuseFile(fs, "/work/target", bytes("old☃"));
  await writeFuseFile(fs, "/work/change", bytes("--- target\n+++ target\n@@ -1 +1 @@\n-old☃\n\\ No newline at end of file\n+new★\n\\ No newline at end of file\n"));
  try {
    const result = await shell.exec("patch -i change", { cwd: "/work" });
    expect(result.exitCode, result.stderr).toBe(0);
    expect(await readFuseFile(fs, "/work/target")).toEqual(bytes("new★"));
  } finally { await shell.dispose(); }
});

test("native patch preserves the published prefix when a later file fails", async () => {
  const { fs, core, shell } = await fixture(false);
  await writeFuseFile(fs, "/work/second", bytes("old\n"));
  await writeFuseFile(fs, "/work/change", bytes(change + "--- second\n+++ second\n@@ -1 +1 @@\n-old\n+new\n"));
  const publish = core.publish!.bind(core);
  vi.spyOn(core, "publish").mockImplementation(async (parent, name, source, options) => {
    if (new TextDecoder().decode(name) === "second") throw new Error("second publication failed");
    return publish(parent, name, source, options);
  });
  try {
    const result = await shell.exec("patch -i change", { cwd: "/work" });
    expect(result.exitCode).not.toBe(0);
    expect(await readFuseFile(fs, "/work/target")).toEqual(bytes("new\n"));
    expect(await readFuseFile(fs, "/work/second")).toEqual(bytes("old\n"));
    expect((await readFuseDirectory(fs, "/work")).some(entry => new TextDecoder().decode(entry.name).startsWith(".patch-"))).toBe(false);
  } finally { await shell.dispose(); }
});

for (const operation of ["create", "delete"] as const) test(`native patch refuses a competing ${operation} entry`, async () => {
  const { fs, backend, core, shell, root } = await fixture(false);
  await writeFuseFile(fs, "/work/change", bytes(operation === "create"
    ? "--- /dev/null\n+++ added\n@@ -0,0 +1 @@\n+new\n"
    : "--- target\n+++ /dev/null\n@@ -1 +0,0 @@\n-old\n"));
  if (operation === "create") {
    const create = core.publish!.bind(core);
    vi.spyOn(core, "publish").mockImplementation(async (...args) => {
      await writeFuseFile(backend, `${root}/added`, bytes("foreign\n"));
      return create(...args);
    });
  } else {
    const remove = core.unlink!.bind(core);
    vi.spyOn(core, "unlink").mockImplementation(async (...args) => {
      await writeFuseFile(backend, `${root}/target`, bytes("foreign\n"));
      return remove(...args);
    });
  }
  try {
    const result = await shell.exec("patch -i change", { cwd: "/work" });
    expect(result.exitCode).not.toBe(0);
    expect(await readFuseFile(fs, `/work/${operation === "create" ? "added" : "target"}`)).toEqual(bytes("foreign\n"));
    expect((await readFuseDirectory(fs, "/work")).some(entry => new TextDecoder().decode(entry.name).startsWith(".patch-"))).toBe(false);
  } finally { await shell.dispose(); }
});

test("patch refuses absent native publication without changing the target", async () => {
  const { backend, shell } = await fixture(false);
  await shell.dispose();
  const core = { ...backend };
  delete core.publish;
  const unsupported = new Shell({ fs: core }).use(diffPatchCommands());
  try {
    const result = await unsupported.exec("patch -i change", { cwd: "/work" });
    expect(result.exitCode).toBe(2);
    expect(result.stderr).toContain("filesystem does not support conditional patch publication");
    expect(await readFuseFile(backend, "/work/target")).toEqual(bytes("old\n"));
  } finally { await unsupported.dispose(); }
});

test("native patch preserves unmatched non-UTF-8 target bytes and records the reject", async () => {
  const { fs, shell } = await fixture(false);
  const original = new Uint8Array([111, 108, 100, 255, 10]);
  await writeFuseFile(fs, "/work/target", original);
  try {
    const result = await shell.exec("patch -i change", { cwd: "/work" });
    expect(result.exitCode).toBe(1);
    expect(result.stderr).toBe("");
    expect(result.stdout).toBe("patching file target\nHunk #1 FAILED at 1.\n1 out of 1 hunk FAILED -- saving rejects to file target.rej\n");
    expect(await readFuseFile(fs, "/work/target")).toEqual(original);
    expect(await readFuseFile(fs, "/work/target.orig")).toEqual(original);
    expect(new TextDecoder().decode(await readFuseFile(fs, "/work/target.rej"))).toBe("--- target\n+++ target\n@@ -1 +1 @@\n-old\n+new\n");
  } finally { await shell.dispose(); }
});
