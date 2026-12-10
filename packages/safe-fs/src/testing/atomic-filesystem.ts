import type { FuseEntry, FuseFileSystem, FuseFileHandle, FuseInode, FuseRevision, FuseStat, ResolvedFusePath } from "../contracts/fuse.js";
import { finishCleanup } from "../contracts/cleanup.js";
import { toByteSource } from "../contracts/io.js";
import { readFuseDirectory, readFuseFile, resolveFusePath, statFusePath, writeFuseFile } from "../fs/fuse-runtime.js";
import { mkdirFusePath, renameFusePath, symlinkFusePath } from "../fs/fuse-path-mutations.js";

export interface AtomicFileSystemConformanceFixture {
  readonly fs: FuseFileSystem;
  readonly peer?: FuseFileSystem;
  readonly root: string;
  dispose(): void | Promise<void>;
}
export interface AtomicFileSystemConformanceOptions {
  readonly createFixture: () => AtomicFileSystemConformanceFixture | Promise<AtomicFileSystemConformanceFixture>;
  readonly includeSymlinks?: boolean;
}
export interface AtomicFileSystemConformanceCase {
  readonly name: string;
  run(): Promise<void>;
}

type AtomicFileSystem = FuseFileSystem & Required<Pick<FuseFileSystem, "publish" | "unlink" | "mkdir" | "rmdir" | "setattr" | "rename">>;
interface Context {
  fs: AtomicFileSystem;
  peer: AtomicFileSystem;
  root: ResolvedFusePath;
  peerRoot: ResolvedFusePath;
  path(name: string): string;
  keep<T extends FuseEntry>(fs: FuseFileSystem, entry: T): T;
}
const encode = (value: string): Uint8Array => new TextEncoder().encode(value);
function check(condition: unknown, message: string): asserts condition {
  if (!condition) throw new Error(message);
}
function revision(stat: FuseStat): FuseRevision {
  check(typeof stat.revision === "object" && stat.revision !== null, "atomic entry must provide a revision receipt");
  return stat.revision;
}
function sameSnapshot(actual: FuseStat, expected: FuseStat): void {
  for (const field of ["type", "size", "mode", "nlink", "mtimeNs", "ctimeNs"] as const) {
    check(actual[field] === expected[field], `snapshot changed ${field}`);
  }
}
async function retainedSnapshot(fs: FuseFileSystem, ino: FuseInode, expected: FuseStat, fh?: FuseFileHandle): Promise<void> {
  sameSnapshot(await fs.getattr(ino, fh, { expected: revision(expected) }), expected);
}
async function pathSnapshot(fs: FuseFileSystem, path: string, expected: FuseStat): Promise<void> {
  const entry = await resolveFusePath(fs, path);
  let failed = false;
  try { await retainedSnapshot(fs, entry.ino, expected); }
  catch (error) { failed = true; throw error; }
  finally { await finishCleanup(entry.forget, failed); }
}
async function bytes(fs: FuseFileSystem, path: string, expected: Uint8Array): Promise<void> {
  const actual = await readFuseFile(fs, path);
  check(actual.length === expected.length && actual.every((value, index) => value === expected[index]), `${path}: incorrect bytes`);
}
async function entries(fs: FuseFileSystem, path: string, expected: readonly string[]): Promise<void> {
  const actual = (await readFuseDirectory(fs, path)).map(entry => new TextDecoder().decode(entry.name)).sort();
  const names = [...expected].sort();
  check(actual.length === names.length && actual.every((name, index) => name === names[index]), `${path}: unexpected directory entries (${actual.join(", ")})`);
}
async function unchangedFile(fs: FuseFileSystem, entry: FuseEntry, fh: FuseFileHandle, path: Context["path"], expected: Uint8Array): Promise<void> {
  await retainedSnapshot(fs, entry.ino, entry.attr, fh);
  await pathSnapshot(fs, path("file"), entry.attr);
  const held = await fs.read(entry.ino, fh, 0n, expected.length + 1);
  check(held.length === expected.length && held.every((byte, index) => byte === expected[index]), "refused publication changed retained bytes");
  await bytes(fs, path("file"), expected); await entries(fs, path(""), ["file"]);
}
async function refuses(operation: () => Promise<unknown>, codes: readonly string[]): Promise<void> {
  try { await operation(); }
  catch (error) {
    const code: unknown = typeof error === "object" && error !== null && "code" in error ? error.code : undefined;
    check(typeof code === "string" && codes.includes(code), `expected ${codes.join(" or ")}, received ${String(code)}`);
    return;
  }
  throw new Error(`expected rejection (${codes.join(" or ")})`);
}

/** Portable checks for native publication and revision guards. Publication owns
 * its private staging; callers never receive or reconstruct staging pathnames. */
export function createAtomicFileSystemConformance(options: AtomicFileSystemConformanceOptions): readonly AtomicFileSystemConformanceCase[] {
  const cases: AtomicFileSystemConformanceCase[] = [];
  const add = (name: string, exercise: (context: Context) => Promise<void>): void => {
    cases.push(Object.freeze({ name, async run() {
      const fixture = await options.createFixture();
      const acquired: { fs: FuseFileSystem; ino: FuseInode }[] = [];
      const roots: ResolvedFusePath[] = [];
      let failed = false;
      const keep = <T extends FuseEntry>(fs: FuseFileSystem, entry: T): T => { acquired.push({ fs, ino: entry.ino }); return entry; };
      try {
        const root = fixture.root;
        check(root.startsWith("/") && !root.includes("\0") && (root === "/" || root.slice(1).split("/").every(part => part !== "" && part !== "." && part !== "..")), "fixture root must be a normalized absolute path");
        const validate = async (fs: FuseFileSystem): Promise<ResolvedFusePath> => {
          for (const method of ["publish", "unlink", "mkdir", "rmdir", "setattr", "rename"] as const) check(typeof fs[method] === "function", `required method ${method} is unavailable`);
          if (options.includeSymlinks) for (const method of ["publishSymlink", "symlink", "readlink"] as const) check(typeof fs[method] === "function", `selected method ${method} is unavailable`);
          const entry = await resolveFusePath(fs, root, { followFinal: false }); roots.push(entry);
          check(entry.attr.type === "directory", "fixture root must be an owned directory, not a symlink");
          for (const capability of ["atomicPublication", "conditionalRemoval"] as const) check(entry.attr[capability] === true, `required capability ${capability} is unavailable`);
          await entries(fs, root, []);
          return entry;
        };
        const fs = fixture.fs as AtomicFileSystem, peer = (fixture.peer ?? fs) as AtomicFileSystem;
        const retained = await validate(fs), peerRoot = peer === fs ? retained : await validate(peer);
        await exercise({ fs, peer, root: retained, peerRoot, keep, path: name => `${root === "/" ? "" : root}/${name}` });
      } catch (error) { failed = true; throw error; }
      finally {
        await finishCleanup(async () => {
          const results = await Promise.allSettled([...acquired.map(({ fs, ino }) => fs.forget(ino, 1)), ...roots.map(root => root.forget())]);
          await fixture.dispose();
          const rejected = results.find(result => result.status === "rejected");
          if (rejected?.status === "rejected") throw rejected.reason;
        }, failed);
      }
    } }));
  };

  add("conditional receipts preserve original snapshots and retained identity", async ({ fs, root, path, keep }) => {
    const created = keep(fs, await fs.publish(root.ino, encode("file"), toByteSource(Uint8Array.of(1, 2)), { expected: null, mode: 0o600 }));
    const original = { ...created.attr }, fh = await fs.open(created.ino);
    try {
      await retainedSnapshot(fs, created.ino, created.attr);
      const publish = () => fs.publish(root.ino, encode("file"), toByteSource(Uint8Array.of(3, 4)), { expected: revision(created.attr), preserveIdentity: true });
      if (root.attr.preserveIdentityPublication !== true) {
        await refuses(publish, ["ENOTSUP"]);
        await unchangedFile(fs, created, fh, path, Uint8Array.of(1, 2));
        return;
      }
      const updated = keep(fs, await publish());
      await refuses(() => retainedSnapshot(fs, created.ino, original, fh), ["EAGAIN"]);
      sameSnapshot(created.attr, original);
      check(created.attr.revision === original.revision, "publication mutated the previously returned snapshot");
      await retainedSnapshot(fs, created.ino, updated.attr, fh);
      const content = await fs.read(created.ino, fh, 0n, 8);
      check(content.length === 2 && content[0] === 3 && content[1] === 4, "identity-preserving publication must update retained handles");
      await fs.unlink(root.ino, encode("file"), { expected: revision(updated.attr) });
      await entries(fs, path(""), []);
    } finally { await fs.release(created.ino, fh); }
  });

  for (const existing of [false, true]) add(`conditional ${existing ? "update" : "create"} has one winner`, async ({ fs, peer, root, peerRoot, path, keep }) => {
    if (existing) keep(fs, await fs.publish(root.ino, encode("file"), toByteSource(Uint8Array.of(0)), { expected: null }));
    const expected = existing ? revision(await statFusePath(fs, path("file"))) : null;
    const peerExpected = existing ? revision(await statFusePath(peer, path("file"))) : null;
    const sources = [Uint8Array.of(1, 2), Uint8Array.of(3, 4, 5)], clients = [fs, peer];
    const results = await Promise.allSettled([
      fs.publish(root.ino, encode("file"), toByteSource(sources[0]!), { expected }),
      peer.publish(peerRoot.ino, encode("file"), toByteSource(sources[1]!), { expected: peerExpected }),
    ]);
    for (const [index, result] of results.entries()) if (result.status === "fulfilled") keep(clients[index]!, result.value);
    check(results.filter(result => result.status === "fulfilled").length === 1, "conditional mutation must have exactly one winner");
    for (const [index, result] of results.entries()) {
      if (result.status === "fulfilled") {
        await pathSnapshot(clients[index]!, path("file"), result.value.attr);
        await bytes(fs, path("file"), sources[index]!); await bytes(peer, path("file"), sources[index]!);
      } else check(result.reason?.code === (existing ? "EAGAIN" : "EEXIST"), "conditional loser must reject its revision or absence conflict");
    }
  });

  add("same-length writes invalidate file revisions", async ({ fs, peer, root, path, keep }) => {
    const created = keep(fs, await fs.publish(root.ino, encode("file"), toByteSource(Uint8Array.of(1, 2)), { expected: null }));
    await writeFuseFile(peer, path("file"), Uint8Array.of(3, 4));
    const current = await statFusePath(fs, path("file"));
    await refuses(() => pathSnapshot(fs, path("file"), created.attr), ["EAGAIN"]);
    await refuses(() => fs.publish(root.ino, encode("file"), toByteSource(Uint8Array.of(5, 6)), { expected: revision(created.attr) }), ["EAGAIN"]);
    await refuses(() => fs.unlink(root.ino, encode("file"), { expected: revision(created.attr) }), ["EAGAIN"]);
    await pathSnapshot(fs, path("file"), current); await bytes(fs, path("file"), Uint8Array.of(3, 4));
  });

  add("missing expected files are not recreated", async ({ fs, root, path, keep }) => {
    const created = keep(fs, await fs.publish(root.ino, encode("file"), toByteSource(Uint8Array.of(1)), { expected: null }));
    await fs.unlink(root.ino, encode("file"));
    await refuses(() => fs.publish(root.ino, encode("file"), toByteSource(Uint8Array.of(2)), { expected: revision(created.attr) }), ["EAGAIN"]);
    await entries(fs, path(""), []);
  });

  add("foreign revision receipts refuse without mutation", async ({ fs, root, path, keep }) => {
    const first = keep(fs, await fs.publish(root.ino, encode("file"), toByteSource(Uint8Array.of(1)), { expected: null }));
    const other = keep(fs, await fs.publish(root.ino, encode("other"), toByteSource(Uint8Array.of(9)), { expected: null }));
    for (const expected of [{} as FuseRevision, revision(other.attr)]) {
      await refuses(() => fs.publish(root.ino, encode("file"), toByteSource(Uint8Array.of(2)), { expected }), ["EAGAIN"]);
      await refuses(() => fs.unlink(root.ino, encode("file"), { expected }), ["EAGAIN"]);
    }
    await pathSnapshot(fs, path("file"), first.attr);
    await bytes(fs, path("file"), Uint8Array.of(1)); await bytes(fs, path("other"), Uint8Array.of(9));
  });

  add("parent replacement refuses guarded publication and removal", async ({ fs, peer, root, path, keep }) => {
    const parent = keep(fs, await fs.mkdir(root.ino, encode("parent"), 0o700));
    const file = keep(fs, await fs.publish(parent.ino, encode("file"), toByteSource(Uint8Array.of(1)), { expected: null }));
    const ancestors = [{ parent: root.ino, name: encode("parent"), ino: parent.ino }];
    await renameFusePath(peer, path("parent"), path("original"));
    await mkdirFusePath(peer, path("parent")); await writeFuseFile(peer, path("parent/file"), Uint8Array.of(9));
    await refuses(() => fs.publish(parent.ino, encode("file"), toByteSource(Uint8Array.of(2)), { expected: revision(file.attr), ancestors }), ["EAGAIN"]);
    await refuses(() => fs.publish(parent.ino, encode("new"), toByteSource(Uint8Array.of(2)), { expected: null, ancestors }), ["EAGAIN"]);
    await refuses(() => fs.unlink(parent.ino, encode("file"), { expected: revision(file.attr), ancestors }), ["EAGAIN"]);
    await refuses(() => fs.mkdir(parent.ino, encode("new"), 0o700, { ancestors }), ["EAGAIN"]);
    await bytes(fs, path("parent/file"), Uint8Array.of(9)); await bytes(fs, path("original/file"), Uint8Array.of(1));
    await entries(fs, path("parent"), ["file"]); await entries(fs, path("original"), ["file"]);
  });

  for (const existing of [false, true]) add(`private staging preserves ${existing ? "existing" : "absent"} output until commit`, async ({ fs, peer, root, path, keep }) => {
    const old = existing ? keep(fs, await fs.publish(root.ino, encode("output"), toByteSource(Uint8Array.of(9)), { expected: null })) : undefined;
    const source = (async function* () {
      yield Uint8Array.of(0, 255);
      await entries(peer, path(""), existing ? ["output"] : []);
      if (existing) await bytes(peer, path("output"), Uint8Array.of(9));
      yield Uint8Array.of(128, 1);
    })();
    keep(fs, await fs.publish(root.ino, encode("output"), source, { expected: old ? revision(old.attr) : null }));
    await bytes(fs, path("output"), Uint8Array.of(0, 255, 128, 1)); await entries(fs, path(""), ["output"]);
  });

  add("publication rechecks destination after staging", async ({ fs, peer, root, path, keep }) => {
    const original = keep(fs, await fs.publish(root.ino, encode("output"), toByteSource(Uint8Array.of(1)), { expected: null }));
    const source = (async function* () { yield Uint8Array.of(2); await writeFuseFile(peer, path("output"), Uint8Array.of(9)); })();
    await refuses(() => fs.publish(root.ino, encode("output"), source, { expected: revision(original.attr) }), ["EAGAIN"]);
    await bytes(fs, path("output"), Uint8Array.of(9)); await entries(fs, path(""), ["output"]);
  });

  for (const change of ["write", "file", "directory"] as const) add(`guarded source ${change} changes survive publication refusal`, async ({ fs, peer, root, path, keep }) => {
    const directory = keep(fs, await fs.mkdir(root.ino, encode("private"), 0o700));
    const file = keep(fs, await fs.publish(directory.ino, encode("file"), toByteSource(Uint8Array.of(1, 2)), { expected: null }));
    const fh = await fs.open(file.ino);
    try {
      const source = (async function* () {
        yield await fs.read(file.ino, fh, 0n, 2);
        if (change === "directory") {
          await renameFusePath(peer, path("private"), path("original"));
          await mkdirFusePath(peer, path("private"));
        } else if (change === "file") await renameFusePath(peer, path("private/file"), path("original"));
        await writeFuseFile(peer, path("private/file"), Uint8Array.of(9, 9));
      })();
      await refuses(() => fs.publish(root.ino, encode("output"), source, {
        expected: null,
        ancestors: [{ parent: root.ino, name: encode("private"), ino: directory.ino }],
        entries: [{ parent: directory.ino, name: encode("file"), expected: revision(file.attr) }],
      }), ["EAGAIN"]);
      await refuses(() => fs.unlink(directory.ino, encode("file"), {
        expected: revision(file.attr), ancestors: [{ parent: root.ino, name: encode("private"), ino: directory.ino }],
      }), ["EAGAIN"]);
      await bytes(fs, path("private/file"), Uint8Array.of(9, 9));
      if (change !== "write") await bytes(fs, path(change === "file" ? "original" : "original/file"), Uint8Array.of(1, 2));
      await entries(fs, path(""), change === "write" ? ["private"] : ["original", "private"]);
    } finally { await fs.release(file.ino, fh); }
  });

  for (const replaced of [false, true]) add(`owned cleanup refuses ${replaced ? "replacement" : "changed"} output`, async ({ fs, peer, root, path, keep }) => {
    const published = keep(fs, await fs.publish(root.ino, encode("output"), toByteSource(Uint8Array.of(1)), { expected: null, ownCleanup: true }));
    check(published.cleanup, "publication must return requested cleanup authority");
    let retired = false;
    try {
      if (replaced) await renameFusePath(peer, path("output"), path("original"));
      await writeFuseFile(peer, path("output"), Uint8Array.of(9));
      retired = true;
      await refuses(() => published.cleanup!.remove(), ["EAGAIN"]);
      await bytes(fs, path("output"), Uint8Array.of(9));
      if (replaced) await bytes(fs, path("original"), Uint8Array.of(1));
      await entries(fs, path(""), replaced ? ["original", "output"] : ["output"]);
    } finally { if (!retired) await published.cleanup.close(); }
  });

  add("owned cleanup removes only its published output", async ({ fs, root, path, keep }) => {
    await writeFuseFile(fs, path("unrelated"), Uint8Array.of(9));
    const published = keep(fs, await fs.publish(root.ino, encode("output"), toByteSource(Uint8Array.of(1)), { expected: null, ownCleanup: true }));
    check(published.cleanup, "publication must return requested cleanup authority");
    await published.cleanup.remove(); await entries(fs, path(""), ["unrelated"]); await bytes(fs, path("unrelated"), Uint8Array.of(9));
  });

  add("unexpected staging children survive cleanup refusal", async ({ fs, root, path, keep }) => {
    const directory = keep(fs, await fs.mkdir(root.ino, encode("private"), 0o700, { expected: null }));
    check((directory.attr.mode! & 0o777) === 0o700, "private directory must have mode 0700");
    await refuses(() => fs.mkdir(root.ino, encode("private"), 0o700, { expected: null }), ["EEXIST"]);
    await writeFuseFile(fs, path("private/unexpected"), Uint8Array.of(9));
    await refuses(() => fs.rmdir(root.ino, encode("private"), { ancestors: [{ parent: root.ino, name: encode("private"), ino: directory.ino }] }), ["ENOTEMPTY"]);
    await bytes(fs, path("private/unexpected"), Uint8Array.of(9)); await entries(fs, path("private"), ["unexpected"]);
  });

  add("directory metadata guards refuse replacements", async ({ fs, peer, root, path, keep }) => {
    const directory = keep(fs, await fs.mkdir(root.ino, encode("directory"), 0o755));
    const ancestors = [{ parent: root.ino, name: encode("directory"), ino: directory.ino }];
    await renameFusePath(peer, path("directory"), path("original")); await mkdirFusePath(peer, path("directory"), { mode: 0o700 });
    await refuses(() => fs.setattr(directory.ino, { mode: 0o777 }, undefined, { ancestors }), ["EAGAIN"]);
    check(((await statFusePath(fs, path("directory"))).mode! & 0o777) === 0o700, "replacement mode must survive");
    check((await statFusePath(fs, path("original"))).mode === directory.attr.mode, "original mode must survive");
  });

  add("conditional append preserves retained identity and exact bytes", async ({ fs, root, path, keep }) => {
    const original = keep(fs, await fs.publish(root.ino, encode("file"), toByteSource(Uint8Array.of(0, 255)), { expected: null }));
    const fh = await fs.open(original.ino);
    try {
      const source = (async function* () { yield await fs.read(original.ino, fh, 0n, 2); yield Uint8Array.of(128, 1); })();
      const publish = () => fs.publish(root.ino, encode("file"), source, { expected: revision(original.attr), preserveIdentity: true });
      if (root.attr.preserveIdentityPublication !== true) {
        await refuses(publish, ["ENOTSUP"]);
        await unchangedFile(fs, original, fh, path, Uint8Array.of(0, 255));
        return;
      }
      const updated = keep(fs, await publish());
      await refuses(() => retainedSnapshot(fs, original.ino, original.attr, fh), ["EAGAIN"]);
      await retainedSnapshot(fs, original.ino, updated.attr, fh);
      await bytes(fs, path("file"), Uint8Array.of(0, 255, 128, 1));
    } finally { await fs.release(original.ino, fh); }
  });

  add("directory creation has one winner", async ({ fs, peer, root, peerRoot, keep }) => {
    const clients = [fs, peer];
    const results = await Promise.allSettled([
      fs.mkdir(root.ino, encode("directory"), 0o700, { expected: null }),
      peer.mkdir(peerRoot.ino, encode("directory"), 0o700, { expected: null }),
    ]);
    for (const [index, result] of results.entries()) if (result.status === "fulfilled") keep(clients[index]!, result.value);
    check(results.filter(result => result.status === "fulfilled").length === 1, "directory creation must have exactly one winner");
    for (const result of results) if (result.status === "rejected") check(result.reason?.code === "EEXIST", "directory loser must reject EEXIST");
  });

  add("guarded directory metadata updates preserve concurrent children", async ({ fs, peer, root, path, keep }) => {
    const directory = keep(fs, await fs.mkdir(root.ino, encode("directory"), 0o755));
    const original = { ...directory.attr };
    await writeFuseFile(peer, path("directory/child"), Uint8Array.of(9));
    const updated = await fs.setattr(directory.ino, { mode: 0o700 }, undefined, {
      ancestors: [{ parent: root.ino, name: encode("directory"), ino: directory.ino }],
    });
    check((updated.mode! & 0o777) === 0o700, "directory metadata must update despite child changes");
    sameSnapshot(directory.attr, original);
    check(directory.attr.revision === original.revision, "metadata update mutated the previously returned snapshot");
    await bytes(fs, path("directory/child"), Uint8Array.of(9));
  });

  add("directory replacement survives owned cleanup refusal", async ({ fs, peer, root, path, keep }) => {
    const directory = keep(fs, await fs.mkdir(root.ino, encode("private"), 0o700, { ownCleanup: true }));
    check(directory.cleanup, "directory must return requested cleanup authority");
    let retired = false;
    try {
      await writeFuseFile(fs, path("private/file"), Uint8Array.of(1));
      await renameFusePath(peer, path("private"), path("original"));
      await mkdirFusePath(peer, path("private")); await writeFuseFile(peer, path("private/unexpected"), Uint8Array.of(9));
      retired = true;
      await refuses(() => directory.cleanup!.remove(), ["EAGAIN"]);
      await bytes(fs, path("original/file"), Uint8Array.of(1)); await bytes(fs, path("private/unexpected"), Uint8Array.of(9));
    } finally { if (!retired) await directory.cleanup.close(); }
  });

  add("unexpected siblings survive post-publication cleanup", async ({ fs, peer, root, path, keep }) => {
    const source = (async function* () { yield Uint8Array.of(1); await writeFuseFile(peer, path("unexpected"), Uint8Array.of(9)); })();
    const published = keep(fs, await fs.publish(root.ino, encode("output"), source, { expected: null, ownCleanup: true }));
    check(published.cleanup, "publication must return requested cleanup authority");
    await published.cleanup.remove();
    await bytes(fs, path("unexpected"), Uint8Array.of(9)); await entries(fs, path(""), ["unexpected"]);
  });

  add("pre-aborted operations leave entries unchanged", async ({ fs, root, path, keep }) => {
    const file = keep(fs, await fs.publish(root.ino, encode("file"), toByteSource(Uint8Array.of(9)), { expected: null }));
    const controller = new AbortController(), reason = new Error("conformance pre-abort"); controller.abort(reason);
    let acquired = 0;
    const source = { [Symbol.asyncIterator]() { acquired++; return (async function* () { yield Uint8Array.of(1); })(); } };
    for (const operation of [
      () => fs.publish(root.ino, encode("new"), source, { expected: null, signal: controller.signal }),
      () => fs.publish(root.ino, encode("file"), source, { expected: revision(file.attr), signal: controller.signal }),
      () => fs.unlink(root.ino, encode("file"), { expected: revision(file.attr), signal: controller.signal }),
      () => fs.mkdir(root.ino, encode("new"), 0o700, { signal: controller.signal }),
      () => fs.setattr(file.ino, { mode: 0o700 }, undefined, { signal: controller.signal }),
    ]) {
      let rejected = false;
      try { await operation(); } catch (error) { rejected = true; check(error === reason, "cancellation must preserve the raw reason"); }
      check(rejected, "pre-aborted operation must reject");
    }
    check(acquired === 0, "pre-aborted publication must not acquire its producer");
    await retainedSnapshot(fs, file.ino, file.attr); await bytes(fs, path("file"), Uint8Array.of(9)); await entries(fs, path(""), ["file"]);
  });

  add("cancellation during staging preserves output and retires the producer", async ({ fs, root, path, keep }) => {
    const file = keep(fs, await fs.publish(root.ino, encode("output"), toByteSource(Uint8Array.of(9)), { expected: null }));
    const controller = new AbortController(), reason = new Error("conformance staging abort"); let closed = 0;
    const source = (async function* () { try { yield Uint8Array.of(1); controller.abort(reason); yield Uint8Array.of(2); } finally { closed++; } })();
    let rejected = false;
    try { await fs.publish(root.ino, encode("output"), source, { expected: revision(file.attr), signal: controller.signal }); }
    catch (error) { rejected = true; check(error === reason, "staging cancellation must preserve the raw reason"); }
    check(rejected && closed === 1, "cancelled staging must reject and close its producer");
    await bytes(fs, path("output"), Uint8Array.of(9)); await entries(fs, path(""), ["output"]);
  });

  if (options.includeSymlinks) {
    add("symlink publication preserves exact target bytes without following them", async ({ fs, root, path, keep }) => {
      await writeFuseFile(fs, path("target"), Uint8Array.of(9));
      const target = encode(path("target"));
      const link = keep(fs, await fs.publishSymlink!(root.ino, encode("output"), target, { expected: null }));
      check(link.attr.type === "symlink", "publication must preserve symlink type");
      const actual = await fs.readlink(link.ino);
      check(actual.length === target.length && actual.every((byte, index) => byte === target[index]), "symlink target bytes changed");
      await bytes(fs, path("target"), Uint8Array.of(9)); await entries(fs, path(""), ["output", "target"]);
    });
    add("symlink replacement survives guarded publication and cleanup refusal", async ({ fs, peer, root, path, keep }) => {
      const original = keep(fs, await fs.publish(root.ino, encode("output"), toByteSource(Uint8Array.of(1)), { expected: null, ownCleanup: true }));
      check(original.cleanup, "publication must return requested cleanup authority");
      let retired = false;
      try {
        await renameFusePath(peer, path("output"), path("original")); await writeFuseFile(peer, path("target"), Uint8Array.of(9));
        await symlinkFusePath(peer, path("target"), path("output"));
        await refuses(() => fs.publish(root.ino, encode("output"), toByteSource(Uint8Array.of(2)), { expected: revision(original.attr) }), ["EAGAIN"]);
        retired = true;
        await refuses(() => original.cleanup!.remove(), ["EAGAIN"]);
        check((await statFusePath(fs, path("output"), { followFinal: false })).type === "symlink", "replacement symlink must survive");
        await bytes(fs, path("target"), Uint8Array.of(9)); await bytes(fs, path("original"), Uint8Array.of(1));
      } finally { if (!retired) await original.cleanup.close(); }
    });
  }
  return Object.freeze(cases);
}
export { fuseAtomicInspections, fuseCommitGuard } from "../fs/fuse-atomic.js";
