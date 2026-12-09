import { createFsBridge, FsError, createMemoryFuseFileSystem, createMountFuseFileSystem, createOverlayFuseFileSystem, createReadOnlyFuseFileSystem, compareFuseInodes, resolveFusePath, readFuseFile, writeFuseFile, mkdirFusePath, symlinkFusePath, readFuseDirectory, statFusePath } from "../../src/core.js";
import { FsError as DirectFsError } from "../../src/contracts/errors.js";
import { createMemoryFuseFileSystem as DirectMemory } from "../../src/fs/memory/index.js";
import type { FsBridgeCodec, FuseFileSystem } from "../../src/core.js";
import { exerciseBridge } from "./bridge-scenarios.js";

export async function runBrowserBridgeChecks(): Promise<string[]> {
  const checks: string[] = [];
  function check(name: string, condition: boolean): void {
    if (!condition) throw new Error(name);
    checks.push(name);
  }
  check("no ambient Node globals", !["Buffer", "process", "require"].some(name => name in globalThis));
  check("canonical constructors in the bridge graph", FsError === DirectFsError && createMemoryFuseFileSystem === DirectMemory);
  const codec: FsBridgeCodec = {
    isEncoding: name => name.toLowerCase() === "utf8" || name.toLowerCase() === "utf-8",
    encode: text => new TextEncoder().encode(text),
    decode: bytes => new TextDecoder("utf-8", { ignoreBOM: true }).decode(bytes)
  };
  const adapter = createMemoryFuseFileSystem();
  const retained: FuseFileSystem[] = [adapter];
  try {
  const bridge = createFsBridge(adapter, { codec });
  check("all 21 bridge operations", new Set(await exerciseBridge(bridge)).size === 21);
  const bytes = await bridge.readFile("/work/file");
  check("honest Uint8Array result", bytes instanceof Uint8Array && Object.getPrototypeOf(bytes) === Uint8Array.prototype);
  bytes.fill(0);
  check("binary result ownership", await bridge.readFile("/work/file", "utf8") === "one");
  try { await bridge.writeFile("/unsupported", "ff", "hex"); throw new Error("expected codec refusal"); }
  catch (error) { check("unsupported codec refused", error instanceof TypeError); }
  try { await statFusePath(adapter, "/unsupported"); throw new Error("unexpected write"); }
  catch (error) { check("no unsupported-codec write", error instanceof FsError && error.code === "ENOENT"); }
  await mkdirFusePath(adapter, "/outside");
  let callbacks = 0;
  Object.assign(adapter, { compareEntry: async () => { callbacks++; return "same"; } });
  const work = await resolveFusePath(adapter, "/work"), outside = await resolveFusePath(adapter, "/outside");
  const controller = new AbortController();
  const reason = { comparison: true };
  controller.abort(reason);
  try {
    check("canonical comparison does not use a replaced callback", await compareFuseInodes(adapter, work.ino, adapter, outside.ino, {}) === false && callbacks === 0);
    try { await compareFuseInodes(adapter, work.ino, adapter, outside.ino, { signal: controller.signal }); throw new Error("expected cancellation"); }
    catch (error) { check("comparison preserves original cancellation reason", error === reason); }
  } finally { await work.forget(); await outside.forget(); }
  const cancelled = createFsBridge(adapter, { codec, signal: controller.signal });
  try { await cancelled.readFile("/work/file"); throw new Error("expected bridge cancellation"); }
  catch (error) { check("bridge keeps ABORT_ERR instead of substituting reason", error !== reason && typeof error === "object" && error !== null && "code" in error && error.code === "ABORT_ERR"); }
  const lower = createMemoryFuseFileSystem();
  const upper = createMemoryFuseFileSystem();
  await writeFuseFile(lower, "/file", new TextEncoder().encode("lower"));
  const readonlyLower = createReadOnlyFuseFileSystem(lower);
  const overlay = createOverlayFuseFileSystem({ lower: readonlyLower, upper });
  const mountRoot = createMemoryFuseFileSystem();
  const mounted = createMountFuseFileSystem([{ path: "/", core: mountRoot, readOnly: false }, { path: "/nested/data", core: overlay, readOnly: false }, { path: "/nested/readonly", core: overlay, readOnly: true }]);
  retained.push(lower, upper, readonlyLower, overlay, mountRoot, mounted);
  const mountedBridge = createFsBridge(mounted, { codec, cwd: "/nested" });
  await mountedBridge.writeFile("data/file", "upper");
  check("shared overlay copy-up through bridge", await mountedBridge.readFile("readonly/file", "utf8") === "upper" && new TextDecoder().decode(await readFuseFile(lower, "/file")) === "lower");
  const data = await resolveFusePath(mounted, "/nested/data/file"), readonly = await resolveFusePath(mounted, "/nested/readonly/file");
  try { check("canonical readonly alias through mount", await compareFuseInodes(mounted, data.ino, mounted, readonly.ino, {}) === true); }
  finally { await data.forget(); await readonly.forget(); }
  try { await mountedBridge.writeFile("readonly/file", "forbidden"); throw new Error("expected readonly refusal"); }
  catch (error) { check("readonly bridge error identity", error instanceof DirectFsError && error.code === "EROFS"); }
  await mountedBridge.rm("data/file");
  try { await mountedBridge.readFile("data/file"); throw new Error("expected whiteout"); }
  catch (error) { check("overlay whiteout through bridge", error instanceof DirectFsError && error.code === "ENOENT"); }
  const first = createMemoryFuseFileSystem();
  const second = createMemoryFuseFileSystem();
  await symlinkFusePath(first, "../second", "/escape");
  const confinedRoot = createMemoryFuseFileSystem();
  const confinedCore = createMountFuseFileSystem([{ path: "/", core: confinedRoot, readOnly: false }, { path: "/first", core: first, readOnly: false }, { path: "/second", core: second, readOnly: false }]);
  retained.push(first, second, confinedRoot, confinedCore);
  const confined = createFsBridge(confinedCore, { codec });
  try { await confined.mkdir("/first/escape/created", { recursive: true }); throw new Error("expected mount refusal"); }
  catch (error) { check("mount confinement is retained by bridge", error instanceof DirectFsError && error.code === "EACCES"); }
  const cwdBridge = createFsBridge(adapter, { codec, cwd: "/work" });
  await writeFuseFile(adapter, "/outside/secret", new TextEncoder().encode("outside"));
  await symlinkFusePath(adapter, "/outside", "/work/escape");
  for (const path of ["/outside/secret", "../outside/secret", "/work-sibling/secret", "escape/secret", "escape/../secret"]) {
    try { await cwdBridge.readFile(path); throw new Error("expected confined read refusal"); }
    catch (error) { check(`cwd denies ${path}`, error instanceof DirectFsError && error.code === "EACCES"); }
  }
  for (const operation of [() => cwdBridge.copyFile("file", "escape/secret"), () => cwdBridge.rename("file", "../outside/secret"), () => cwdBridge.symlink("/outside/secret", "new-link")]) {
    try { await operation(); throw new Error("expected confined mutation refusal"); }
    catch (error) { check("cwd denies mutation operand", error instanceof DirectFsError && error.code === "EACCES"); }
  }
  check("outside content survives confinement denials", new TextDecoder().decode(await readFuseFile(adapter, "/outside/secret")) === "outside");
  check("contained link metadata remains readable", (await cwdBridge.lstat("escape")).isSymbolicLink() && await cwdBridge.readlink("escape") === "/outside");
  await cwdBridge.writeFile("..\\literal", "literal");
  check("virtual backslash is a filename character", await cwdBridge.readFile("..\\literal", "utf8") === "literal");
  await cwdBridge.writeFile("created", "bounded");
  check("absolute and relative contained paths agree", await cwdBridge.readFile("/work/created", "utf8") === "bounded");
  check("mount refusal has no effects", (await readFuseDirectory(second, "/")).length === 0);
  const mountBackend = createMemoryFuseFileSystem();
  await mkdirFusePath(mountBackend, "/work");
  await mkdirFusePath(mountBackend, "/mnt/work", { recursive: true });
  await writeFuseFile(mountBackend, "/work/file", new TextEncoder().encode("decoy"));
  await writeFuseFile(mountBackend, "/mnt/work/file", new TextEncoder().encode("outside"));
  await symlinkFusePath(mountBackend, "/mnt/work/file", "/work/link");
  await symlinkFusePath(mountBackend, "/mnt/work", "/work/dir");
  const cwdRoot = createMemoryFuseFileSystem();
  const cwdCore = createMountFuseFileSystem([{ path: "/", core: cwdRoot, readOnly: false }, { path: "/mnt", core: mountBackend, readOnly: false }]);
  retained.push(mountBackend, cwdRoot, cwdCore);
  const mountedCwd = createFsBridge(cwdCore, { codec, cwd: "/mnt/work" });
  for (const operation of [() => mountedCwd.readFile("link"), () => mountedCwd.writeFile("link", "denied"), () => mountedCwd.copyFile("file", "dir/file"), () => mountedCwd.rename("file", "dir/new")]) {
    try { await operation(); throw new Error("expected canonical original-operand refusal"); }
    catch (error) { check("mounted canonical operand disagreement denied", error instanceof DirectFsError && error.code === "EACCES"); }
  }
  check("mounted original and outside contents survive", new TextDecoder().decode(await readFuseFile(mountBackend, "/work/file")) === "decoy" && new TextDecoder().decode(await readFuseFile(mountBackend, "/mnt/work/file")) === "outside");
  check("mounted missing destination is not created", (await readFuseDirectory(mountBackend, "/mnt/work")).length === 1);
  try { await mountedCwd.symlink("/mnt/work/file", "new-absolute"); throw new Error("expected absolute target refusal"); }
  catch (error) { check("confined absolute link creation is unsupported", error instanceof Error && "code" in error && error.code === "ENOTSUP"); }
  check("absolute link refusal has no creation effect", !(await readFuseDirectory(mountBackend, "/work")).some(entry => new TextDecoder().decode(entry.name) === "new-absolute"));
  await mountedCwd.symlink("file", "relative");
  check("relative target migration preserves stored text and destination", await mountedCwd.readlink("relative") === "file" && await mountedCwd.readFile("relative", "utf8") === "decoy");
  const empty = createMemoryFuseFileSystem();
  retained.push(empty);
  const missingBoundary = createFsBridge(empty, { codec, cwd: "/new/root" });
  try { await missingBoundary.mkdir("nested", { recursive: true }); throw new Error("expected outside ancestor refusal"); }
  catch (error) { check("missing outside ancestor creation denied", error instanceof DirectFsError && error.code === "EACCES"); }
  check("missing boundary refusal has no ancestor effects", (await readFuseDirectory(empty, "/")).length === 0);
  await Promise.all(Array.from({ length: 4 }, async (_value, index) => {
    await mountedBridge.writeFile(`data/concurrent-${index}`, String(index));
    check(`concurrent bridge write ${index}`, await mountedBridge.readFile(`data/concurrent-${index}`, "utf8") === String(index));
  }));
  return checks;
  } finally { for (const core of retained.reverse()) await core.destroy(); }
}
