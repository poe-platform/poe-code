import assert from "node:assert/strict";
import test from "node:test";
import { BytePath } from "@poe-code/safe-fs";
import { statFusePath, type FuseFileSystem, type FuseInode, type FuseStat, type FuseDirectoryHandle } from "@poe-code/safe-fs/runtime-core";
import { createCommandArguments, FsError, toByteSource } from "safe-bash-contracts";
import { createChmodCommand, type ChmodCommandsOptions } from "./index.js";

const encoder = new TextEncoder();
const rawPath = new BytePath(Uint8Array.from([...encoder.encode("/tree/"), 0xff]));

async function fixture() {
  const root = {} as FuseInode;
  const nodes = new Map<FuseInode, { attr: FuseStat; children: { name: Uint8Array; ino: FuseInode }[]; target?: Uint8Array }>();
  nodes.set(root, { attr: { type: "directory", size: 0n, mode: 0o755 }, children: [] });
  function add(parent: FuseInode, name: Uint8Array, type: FuseStat["type"] = "file", target?: string) {
    const ino = {} as FuseInode;
    nodes.set(ino, { attr: { type, size: 0n, mode: type === "directory" ? 0o700 : 0o600 }, children: [],
      ...(target === undefined ? {} : { target: encoder.encode(target) }) });
    nodes.get(parent)!.children.push({ name, ino });
    return ino;
  }
  const directory = add(root, encoder.encode("tree"), "directory");
  add(directory, Uint8Array.of(0xff));
  add(directory, encoder.encode("ascii"));
  const owner: FuseFileSystem = {
    root,
    async destroy() {},
    async access() {},
    async lookup(parent, name) {
      const child = nodes.get(parent)!.children.find(child => child.name.length === name.length && child.name.every((byte, index) => byte === name[index]));
      if (!child) throw new FsError("ENOENT");
      return { ino: child.ino, attr: { ...nodes.get(child.ino)!.attr } };
    },
    async forget() {},
    async getattr(ino) { return { ...nodes.get(ino)!.attr }; },
    async setattr(ino, changes) {
      const node = nodes.get(ino)!;
      node.attr = { ...node.attr, ...changes };
      return { ...node.attr };
    },
    async readlink(ino) { return nodes.get(ino)!.target!; },
    async opendir() { return {} as FuseDirectoryHandle; },
    async readdir(ino, _handle, offset, maxEntries) {
      const children = nodes.get(ino)!.children;
      const start = Number(offset);
      return { entries: children.slice(start, start + maxEntries).map((child, index) => ({
        name: child.name, ino: child.ino, type: nodes.get(child.ino)!.attr.type, nextOffset: BigInt(start + index + 1),
      })), eof: start + maxEntries >= children.length };
    },
    async releasedir() {},
    async open() { throw new Error("unexpected open"); },
    async read() { throw new Error("unexpected read"); },
    async release() { throw new Error("unexpected release"); },
  };
  const controller = new AbortController();
  const references = new Map<object, number>();
  const handles = new Set<object>();
  const lookedUp: number[][] = [], pageSizes: number[] = [];
  let abortOnRawLookup = false;
  const fs = new Proxy(owner, { get(target, key) {
    if (key === "lookup") return async (...args: Parameters<typeof owner.lookup>) => {
      const entry = await owner.lookup(...args);
      references.set(entry.ino, (references.get(entry.ino) ?? 0) + 1);
      lookedUp.push([...args[1]]);
      if (abortOnRawLookup && args[1][0] === 0xff) controller.abort(new Error("cancel raw lookup"));
      return entry;
    };
    if (key === "forget") return async (...args: Parameters<typeof owner.forget>) => {
      const remaining = (references.get(args[0]) ?? 0) - args[1];
      assert.ok(remaining >= 0);
      if (remaining) references.set(args[0], remaining);
      else references.delete(args[0]);
      return owner.forget(...args);
    };
    if (key === "opendir") return async (...args: Parameters<typeof owner.opendir>) => {
      const handle = await owner.opendir(...args); handles.add(handle); return handle;
    };
    if (key === "readdir") return async (...args: Parameters<typeof owner.readdir>) => {
      pageSizes.push(args[3]);
      // One entry per page exercises the exact entry-budget boundary.
      return owner.readdir(args[0], args[1], args[2], Math.min(1, args[3]), args[4]);
    };
    if (key === "releasedir") return async (...args: Parameters<typeof owner.releasedir>) => {
      assert.ok(handles.delete(args[1])); return owner.releasedir(...args);
    };
    const value = Reflect.get(target, key, target);
    return typeof value === "function" ? value.bind(target) : value;
  } });
  return {
    owner, directory, add, lookedUp, pageSizes,
    cancelOnRawLookup() { abortOnRawLookup = true; },
    async run(args = ["-R", "644", "tree"], options: ChmodCommandsOptions = {}) {
      const values = createCommandArguments(args);
      let stdout = "", stderr = "";
      try {
        const result = await createChmodCommand(options).execute({
          command: "chmod", args: values.args, argumentValues: values, cwd: "/", env: {}, fs,
          stdin: toByteSource(""), signal: controller.signal,
          stdout: { async write(bytes) { stdout += new TextDecoder("utf-8", { ignoreBOM: true }).decode(bytes); } },
          stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
        });
        return { ...result, stdout, stderr };
      } finally {
        assert.equal(references.size, 0, "all lookup references released");
        assert.equal(handles.size, 0, "all directory handles released");
        assert.ok(pageSizes.every(size => size <= 128), "bounded directory pages");
      }
    },
  };
}

test("recursive chmod processes raw byte names before later siblings and deferred directories", async () => {
  const tree = await fixture();
  assert.deepEqual(await tree.run(), { exitCode: 0, stdout: "", stderr: "" });
  for (const path of [rawPath, "/tree/ascii", "/tree"]) assert.equal((await statFusePath(tree.owner, path)).mode! & 0o777, 0o644);
  assert.deepEqual(tree.lookedUp.slice(1), [[0xff], [...encoder.encode("ascii")]]);
});

test("verbose chmod preserves BOM names, escapes raw bytes, and retains ordinary ASCII output", async () => {
  const tree = await fixture();
  tree.add(tree.directory, encoder.encode("\ufeffbom"));
  assert.deepEqual(await tree.run(["-Rv", "644", "tree"]), {
    exitCode: 0, stderr: "",
    stdout: ["'tree/\\377'", "'tree/ascii'", "'tree/'$'\\357\\273\\277''bom'"].map(name => `mode of ${name} changed from 0600 (rw-------) to 0644 (rw-r--r--)\n`).join("")
      + "mode of 'tree' changed from 0700 (rwx------) to 0644 (rw-r--r--)\n",
  });
  assert.equal((await statFusePath(tree.owner, "/tree/\ufeffbom")).mode! & 0o777, 0o644);
});

test("raw names retain entry and depth limits and release resources at the boundary", async () => {
  for (const limits of [{ maxEntries: 2 }, { maxDepth: 0 }]) {
    const tree = await fixture();
    const result = await tree.run(undefined, { limits });
    assert.equal(result.exitCode, 1);
    assert.ok(result.stderr.includes("metadata traversal limit"), result.stderr);
    assert.equal((await statFusePath(tree.owner, rawPath)).mode! & 0o777, "maxEntries" in limits ? 0o644 : 0o600);
    assert.equal((await statFusePath(tree.owner, "/tree/ascii")).mode! & 0o777, 0o600);
    assert.equal((await statFusePath(tree.owner, "/tree")).mode! & 0o777, 0o700);
    if ("maxEntries" in limits) assert.deepEqual(tree.pageSizes, [2, 1]);
  }
});

test("cancellation during a raw-name lookup releases the newly retained inode and directory", async () => {
  const tree = await fixture();
  tree.cancelOnRawLookup();
  await assert.rejects(tree.run(), { message: "cancel raw lookup" });
  assert.equal((await statFusePath(tree.owner, rawPath)).mode! & 0o777, 0o600);
  assert.equal((await statFusePath(tree.owner, "/tree/ascii")).mode! & 0o777, 0o600);
});

test("logical chmod resolves raw symlink names and links below raw directories", async () => {
  const tree = await fixture();
  const directory = new BytePath(Uint8Array.from([...encoder.encode("/tree/"), 0xfe]));
  const nested = tree.add(tree.directory, Uint8Array.of(0xfe), "directory");
  tree.add(tree.owner.root, encoder.encode("target"));
  tree.add(nested, Uint8Array.of(0xff), "symlink", "/target");
  tree.add(tree.directory, encoder.encode("link"), "symlink", "/target");
  assert.deepEqual(await tree.run(["-RL", "644", "tree"]), { exitCode: 0, stdout: "", stderr: "" });
  assert.equal((await statFusePath(tree.owner, "/target")).mode! & 0o777, 0o644);
  assert.equal((await statFusePath(tree.owner, directory)).mode! & 0o777, 0o644);
});
