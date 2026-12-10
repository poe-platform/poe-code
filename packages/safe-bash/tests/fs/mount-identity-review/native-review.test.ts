import { createNodeFsBridge } from "@poe-code/safe-fs";
import { linkFusePath, readFuseDirectory, readFuseFile, readlinkFusePath, statFusePath, symlinkFusePath, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import native from "node:fs/promises";
import { after, test } from "node:test";
import { fileURLToPath } from "node:url";
import { FsError } from "../../../src/contracts/index.js";
import type { ErrnoCode } from "../../../src/contracts/index.js";
import type { FuseFileSystem, FuseInode } from "@poe-code/safe-fs/runtime-core";
import { openRealFuseFileSystem } from "../../../src/fs/real/index.js";

const sentinel = new Uint8Array([...new TextEncoder().encode("independent native preservation\n"), 0, 255, 10]);
const previous = new Uint8Array([0, 254, 1, 10, 79, 76, 68]);
const observations: Record<string, unknown>[] = [];
const mutationMethods = new Set(["write", "append", "setattr", "create", "rename", "unlink", "link", "symlink", "mkdir", "rmdir"]);
type Event = {
  method: string;
  phase: "call" | "return" | "throw";
  path: string;
  destination?: string;
  destructive: boolean;
  code?: string;
  same?: boolean;
  creation?: unknown;
};

function codeOf(error: unknown): string | undefined {
  return typeof error === "object" && error !== null && "code" in error && typeof error.code === "string" ? error.code : undefined;
}

function errorRecord(error: unknown): unknown {
  return error instanceof FsError
    ? { name: error.name, code: error.code, syscall: error.syscall, path: error.path, dest: error.dest }
    : error instanceof Error ? { name: error.name, message: error.message, code: codeOf(error) } : error ?? null;
}

async function traceNative(filesystem: FuseFileSystem, action: () => Promise<void>) {
  const events: Event[] = [];
  const originals = new Map<string, unknown>();
  const paths = new Map<FuseInode, string>([[filesystem.root, "/"]]);
  const named = new Set(["lookup", "create", "unlink", "rmdir", "mkdir", "symlink"]);
  for (const method of Object.keys(filesystem)) {
    const original: unknown = Reflect.get(filesystem, method);
    if (typeof original !== "function" || method === "destroy") continue;
    originals.set(method, original);
    Reflect.set(filesystem, method, async (...parameters: unknown[]) => {
      const parent = paths.get(parameters[0] as FuseInode) ?? "<retained>";
      const path = named.has(method) ? `${parent === "/" ? "" : parent}/${Buffer.from(parameters[1] as Uint8Array).toString()}` : parent;
      const event: Event = { method, phase: "call", path, destructive: mutationMethods.has(method),
        ...(method === "sameInode" ? { destination: paths.get(parameters[1] as FuseInode)! } : {}) };
      events.push(event);
      try {
        const result: unknown = await Reflect.apply(original, filesystem, parameters);
        if (result && typeof result === "object" && "ino" in result) paths.set(result.ino as FuseInode, path);
        events.push({ ...event, phase: "return",
          ...(method === "sameInode" && typeof result === "boolean" ? { same: result } : {}),
          ...(method === "create" && result && typeof result === "object" && "creation" in result ? { creation: result.creation } : {}),
        });
        return result;
      } catch (error) {
        const code = codeOf(error);
        events.push({ ...event, phase: "throw", ...(code === undefined ? {} : { code }) });
        throw error;
      }
    });
  }
  let failure: unknown;
  try { await action(); }
  catch (error) { failure = error; }
  finally { for (const [method, original] of originals) Reflect.set(filesystem, method, original); }
  return { events, failure };
}

async function snapshot(filesystem: FuseFileSystem): Promise<Record<string, Record<string, unknown>>> {
  const result: Record<string, Record<string, unknown>> = {};
  for (const path of ["/", ...(await readFuseDirectory(filesystem, "/")).map((entry) => `/${Buffer.from(entry.name).toString()}`).sort()]) {
    const stat = await statFusePath(filesystem, path, { followFinal: false });
    const entry: Record<string, unknown> = {
      type: stat.type, size: stat.size, mode: stat.mode, dev: stat.dev, ino: stat.ino, nlink: stat.nlink,
      mtimeNs: stat.mtimeNs, ctimeNs: stat.ctimeNs, birthtimeNs: stat.birthtimeNs,
    };
    if (stat.type === "file") {
      const bytes = await readFuseFile(filesystem, path, { maxBytes: 1024 * 1024 });
      entry.base64 = Buffer.from(bytes).toString("base64");
      entry.sha256 = createHash("sha256").update(bytes).digest("hex");
    }
    if (stat.type === "symlink") entry.target = await readlinkFusePath(filesystem, path);
    result[path] = entry;
  }
  return result;
}

type Row = {
  name: string;
  alias?: "same-path" | "hardlink" | "symlink";
  exclusive?: boolean;
  missingSource?: boolean;
  missingDestination?: boolean;
  dangling?: boolean;
  code?: ErrnoCode;
};

const rows: readonly Row[] = [
  { name: "direct native same-path alias rejects before any native write", alias: "same-path", code: "EINVAL" },
  { name: "direct native hardlink alias rejects before any native write", alias: "hardlink", code: "EINVAL" },
  { name: "direct native symlink alias rejects before any native write", alias: "symlink", code: "EINVAL" },
  { name: "exclusive same-path alias gives EEXIST before EINVAL", alias: "same-path", exclusive: true, code: "EEXIST" },
  { name: "exclusive hardlink alias gives EEXIST before EINVAL", alias: "hardlink", exclusive: true, code: "EEXIST" },
  { name: "exclusive symlink alias gives EEXIST before EINVAL", alias: "symlink", exclusive: true, code: "EEXIST" },
  { name: "missing source gives ENOENT before existing exclusive destination", missingSource: true, exclusive: true, code: "ENOENT" },
  { name: "exclusive dangling destination gives EEXIST without following link", dangling: true, exclusive: true, code: "EEXIST" },
  { name: "unrelated exclusive existing destination rejects without native mutation", exclusive: true, code: "EEXIST" },
  { name: "distinct overwrite writes destination only after native identity preflight" },
  { name: "default new destination copies complete binary payload", missingDestination: true },
  { name: "exclusive new destination copies complete binary payload", missingDestination: true, exclusive: true },
];

for (const row of rows) {
  test(row.name, async (context) => {
    const root = await native.mkdtemp(fileURLToPath(new URL(".native-fixture-", import.meta.url)));
    const filesystem = await openRealFuseFileSystem(root);
    context.after(async () => { await filesystem.destroy(); await native.rm(root, { recursive: true, force: true }); });
    await writeFuseFile(filesystem, "/source", sentinel);
    const source = row.missingSource ? "/missing-source" : "/source";
    const destination = row.alias === "same-path" ? "/source" : "/target";
    if (row.alias === "hardlink") await linkFusePath(filesystem, "/source", destination);
    else if (row.alias === "symlink" || row.dangling) await symlinkFusePath(filesystem, row.dangling ? "/absent" : "/source", destination);
    else if (row.alias !== "same-path" && !row.missingDestination) await writeFuseFile(filesystem, destination, previous);
    const before = await snapshot(filesystem);
    const result = await traceNative(filesystem, () => createNodeFsBridge(filesystem).copyFile(source, destination, row.exclusive ? 1 : 0));
    const afterState = await snapshot(filesystem);
    observations.push({ name: row.name, source, destination, exclusive: row.exclusive ?? false, before, after: afterState, failure: errorRecord(result.failure), events: result.events });
    assert.deepEqual(afterState["/source"], before["/source"], "source bytes, identity and non-atime metadata are preserved");
    assert.deepEqual(await readFuseFile(filesystem, "/source"), sentinel);
    if (row.code) {
      assert.deepEqual(afterState, before, "all bytes, links, namespace and non-atime metadata survive rejection");
      assert.ok(result.failure instanceof FsError, `expected ${row.code}, received ${JSON.stringify(errorRecord(result.failure))}`);
      assert.equal(result.failure.code, row.code);
      assert.equal(result.failure.syscall, "copyFile");
      assert.equal(result.failure.path, source);
      assert.equal(result.failure.dest, destination);
      assert.deepEqual(result.events.filter((event) => event.phase === "call" && event.destructive), [], "preflight rejection must precede every potentially destructive native call, even if native would return the same error");
      if (row.alias) assert.deepEqual(await readFuseFile(filesystem, destination), sentinel);
    } else {
      assert.equal(result.failure, undefined);
      assert.deepEqual(await readFuseFile(filesystem, destination), sentinel);
      assert.deepEqual(Object.keys(afterState).sort(), ["/", "/source", "/target"]);
      const destructiveCalls = result.events.filter((event) => event.phase === "call" && event.destructive);
      assert.ok(destructiveCalls.some(event => event.method === "write" && event.path === "/target"));
      const truncateIndex = result.events.findIndex(event => event.phase === "call" && event.method === "setattr" && event.path === "/target");
      const identityIndex = row.missingDestination
        ? result.events.findIndex(event => event.phase === "return" && event.method === "create" && event.path === "/target" && event.creation === "created")
        : result.events.findIndex(event => event.phase === "return" && event.method === "sameInode" && event.same === false);
      assert.ok(identityIndex >= 0 && truncateIndex > identityIndex, "completed native identity comparison or fresh creation receipt precedes truncation");
      assert.notEqual(afterState[destination]!.ino, before["/source"]!.ino, "destination has an independent native inode");
      assert.ok(destructiveCalls.every(event => event.path === "/target"), "copy mutates only its selected destination");
    }
    if (row.alias && !row.exclusive) {
      const identity = result.events.find(event => event.method === "sameInode" && event.phase === "return");
      assert.ok(identity);
      assert.equal(identity.same, true);
      const sourceStat = await statFusePath(filesystem, source);
      const targetStat = await statFusePath(filesystem, destination);
      assert.equal(targetStat.dev, sourceStat.dev);
      assert.equal(targetStat.ino, sourceStat.ino);
    }
    if (row.dangling) assert.equal(result.events.some((event) => event.method === "readlink" && event.phase === "call" && event.path === "/target"), false);
    if (row.missingSource) assert.equal(result.events.some((event) => event.path === "/target"), false, "source resolution error wins before inspecting destination");
  });
}

after(async () => {
  if (process.env.NATIVE_IDENTITY_REVIEW_EVIDENCE) await native.writeFile(process.env.NATIVE_IDENTITY_REVIEW_EVIDENCE, `${JSON.stringify(observations, (_key, value: unknown) => typeof value === "bigint" ? value.toString() : value, 2)}\n`);
});
