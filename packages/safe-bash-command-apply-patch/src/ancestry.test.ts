import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import {
  mkdirFusePath, readFuseFile, renameFusePath, resolveFusePath, writeFuseFile,
  type FuseAncestorBinding, type FuseFileSystem,
} from "@poe-code/safe-fs/runtime-core";
import { toByteSource } from "safe-bash-contracts";
import { createApplyPatchCommand, createApplyPatchCommands } from "./index.js";
import { run } from "./helpers.test-support.js";
import { Work } from "./shared.js";

for (const depth of [8, 16, 32]) for (const failure of ["budget", "cancel", "partial-budget", "partial-cancel", "yield"] as const) {
  test(`ancestry stops before pending publication: depth=${depth}, failure=${failure}`, async t => {
    const memory = createMemoryFuseFileSystem();
    const directory = "/d".repeat(depth), path = `${directory}/file`;
    await mkdirFusePath(memory, directory, { recursive: true });
    const controller = new AbortController(), reason = new Error("ancestry cancelled");
    let armed = false, building = false, publications = 0, encodings = 0, charged = 0;
    let lookups = 0, retained = 0, released = 0, diagnostic = "";
    let exhaust: () => void;
    const handles = new Set<unknown>();
    const fs: FuseFileSystem = { ...memory,
      async lookup(...args) {
        if (Buffer.from(args[1]).toString() === "file" && ++lookups === 2) armed = true;
        const entry = await memory.lookup(...args);
        retained++;
        return entry;
      },
      async forget(ino, count) { released += count; await memory.forget(ino, count); },
      async createAnonymous(...args) {
        const entry = await memory.createAnonymous!(...args);
        handles.add(entry.fh);
        return entry;
      },
      async release(...args) { handles.delete(args[1]); await memory.release(...args); },
      async publish(...args) { publications++; return memory.publish!(...args); },
    };
    const step = Work.prototype.step;
    t.mock.method(Work.prototype, "step", function(this: Work, amount = 1) {
      step.call(this, amount);
      if (building) charged += amount;
    });
    const fsCall = Work.prototype.fs;
    t.mock.method(Work.prototype, "fs", function<Value>(this: Work, target: string, operation: () => Promise<Value>) {
      return fsCall.call(this, target, async () => {
        if (armed && target === path) {
          armed = false;
          exhaust = () => this.step(this.limits.maxWork - Reflect.get(this, "units"));
          if (failure === "budget") this.step(this.limits.maxWork - Reflect.get(this, "units"));
          if (failure === "cancel") controller.abort(reason);
          if (failure === "yield") {
            Reflect.set(this, "nextYield", Reflect.get(this, "units") + 4);
            setImmediate(() => controller.abort(reason));
          }
          building = true;
        }
        return operation();
      });
    });
    const encode = TextEncoder.prototype.encode;
    t.mock.method(TextEncoder.prototype, "encode", function(this: TextEncoder, text = "") {
      if (building && text === "d") encodings++;
      return encode.call(this, text);
    });
    const encodeInto = TextEncoder.prototype.encodeInto;
    t.mock.method(TextEncoder.prototype, "encodeInto", function(this: TextEncoder, text: string, bytes: Uint8Array) {
      const result = encodeInto.call(this, text, bytes);
      if (building && text === "d") {
        encodings++;
        assert.ok(charged >= bytes.length + 1, "charge bytes and binding before encoding");
        if (encodings === 1 && failure === "partial-budget") exhaust();
        if (encodings === 1 && failure === "partial-cancel") controller.abort(reason);
      }
      return result;
    });
    try {
      const operation = Promise.resolve(createApplyPatchCommand({ limits: { maxWork: 1_000_000 } }).execute({
        command: "apply_patch", args: [], cwd: "/", env: {}, fs, signal: controller.signal,
        stdin: toByteSource(`*** Begin Patch\n*** Add File: ${path}\n+new\n*** End Patch\n`),
        stdout: { async write() { assert.fail("interrupted ancestry cannot report success"); } },
        stderr: { async write(bytes) { diagnostic += Buffer.from(bytes); } },
      }));
      if (failure === "budget" || failure === "partial-budget") {
        assert.equal((await operation).exitCode, 1);
        assert.match(diagnostic, /maxWork limit exceeded/);
      } else await assert.rejects(operation, error => error === reason);
      assert.equal(building, true);
      assert.equal(publications, 0, "pending mutation must not reach the backend");
      assert.ok(encodings < depth, `materialized all ${encodings} ancestor names`);
      if (failure === "budget" || failure === "cancel") { assert.equal(encodings, 0); assert.equal(charged, 0); }
      else if (failure === "yield") assert.ok(charged > 0, "ancestry must use the normal work yield cadence");
      else assert.equal(encodings, 1, "stop partway through the ancestry");
      assert.equal(handles.size, 0, "release staged document handles after interruption");
      assert.equal(released, retained, "release all retained ancestor lookups");
    } finally { await memory.destroy(); }
  });
}

for (const depth of [8, 16, 32]) test(`missing parents retain exact root-to-leaf bindings: depth=${depth}`, async () => {
  const memory = createMemoryFuseFileSystem();
  const entries = [memory.root], names = Array.from({ length: depth }, (_, index) => `é${index}`);
  let directories = 0, publications = 0;
  const check = (bindings: readonly FuseAncestorBinding[] | undefined, count: number) => {
    assert.deepEqual(bindings, names.slice(0, count).map((name, index) => ({
      parent: entries[index], ino: entries[index + 1], name: new TextEncoder().encode(name),
    })));
  };
  const fs: FuseFileSystem = { ...memory,
    async mkdir(...args) {
      check(args[3]?.ancestors, directories);
      const entry = await memory.mkdir!(...args);
      entries.push(entry.ino);
      directories++;
      return entry;
    },
    async publish(...args) {
      check(args[3].ancestors, depth);
      publications++;
      return memory.publish!(...args);
    },
  };
  try {
    const path = "/" + names.join("/") + "/file";
    const result = await run("apply_patch", [], { fs, commands: createApplyPatchCommands(),
      stdin: `*** Begin Patch\n*** Add File: ${path}\n+new\n*** End Patch\n` });
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(directories, depth);
    assert.equal(publications, 1);
    assert.equal(Buffer.from(await readFuseFile(memory, path)).toString(), "new\n");
  } finally { await memory.destroy(); }
});

for (const kind of ["add", "update", "delete", "move", "mkdir"] as const) for (const stale of [false, true]) {
  test(`nested ${kind} validates ordered retained ancestry: stale=${stale}`, async () => {
    const memory = createMemoryFuseFileSystem();
    await mkdirFusePath(memory, "/a/b", { recursive: true });
    await writeFuseFile(memory, "/a/b/old", Buffer.from("old\n"));
    const a = await resolveFusePath(memory, "/a"), b = await resolveFusePath(memory, "/a/b");
    const expected = [
      { parent: memory.root, ino: a.ino, name: new Uint8Array(Buffer.from("a")) },
      { parent: a.ino, ino: b.ino, name: new Uint8Array(Buffer.from("b")) },
    ];
    let mutations = 0;
    const check = async (bindings: readonly FuseAncestorBinding[] | undefined) => {
      assert.deepEqual(bindings?.slice(0, 2), expected);
      if (++mutations === 1 && stale) {
        await renameFusePath(memory, "/a", "/retired");
        await mkdirFusePath(memory, "/a/b", { recursive: true });
      }
    };
    const fs: FuseFileSystem = { ...memory,
      async mkdir(...args) { await check(args[3]?.ancestors); return memory.mkdir!(...args); },
      async publish(...args) { await check(args[3].ancestors); return memory.publish!(...args); },
      async unlink(...args) { await check(args[2]?.ancestors); return memory.unlink!(...args); },
    };
    const patches = {
      add: "*** Add File: /a/b/new\n+new\n",
      update: "*** Update File: /a/b/old\n@@\n-old\n+new\n",
      delete: "*** Delete File: /a/b/old\n",
      move: "*** Update File: /a/b/old\n*** Move to: /a/b/new\n",
      mkdir: "*** Add File: /a/b/c/new\n+new\n",
    };
    try {
      const result = await run("apply_patch", [], { fs, commands: createApplyPatchCommands(),
        stdin: `*** Begin Patch\n${patches[kind]}*** End Patch\n` });
      assert.equal(result.exitCode, stale ? 1 : 0, result.stderr);
      assert.equal(mutations, stale ? 1 : kind === "move" || kind === "mkdir" ? 2 : 1);
      if (stale) assert.equal(Buffer.from(await readFuseFile(memory, "/retired/b/old")).toString(), "old\n");
      else if (kind === "delete" || kind === "move") await assert.rejects(readFuseFile(memory, "/a/b/old"));
      if (!stale && kind !== "delete") {
        const path = kind === "update" ? "/a/b/old" : kind === "mkdir" ? "/a/b/c/new" : "/a/b/new";
        assert.equal(Buffer.from(await readFuseFile(memory, path)).toString(), kind === "move" ? "old\n" : "new\n");
      }
    } finally { await a.forget(); await b.forget(); await memory.destroy(); }
  });
}
