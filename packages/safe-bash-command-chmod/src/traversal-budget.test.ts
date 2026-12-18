import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { mkdirFusePath, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createCommandArguments, FsError, toByteSource } from "safe-bash-contracts";
import { createChmodCommand } from "./index.js";

for (const scenario of [
  { name: "three inaccessible children", count: 3, error: "EACCES", recursive: true, maxEntries: 2 },
  { name: "longer inaccessible suffix", count: 12, error: "EACCES", recursive: true, maxEntries: 2 },
  { name: "removed children", count: 3, error: "ENOENT", recursive: true, maxEntries: 2 },
  { name: "successful child before exhaustion", count: 3, error: undefined, recursive: true, maxEntries: 2 },
  { name: "successful children exactly once", count: 3, error: undefined, recursive: true, maxEntries: 4 },
  { name: "failed operands before exhaustion", count: 3, error: "EACCES", recursive: false, maxEntries: 2 },
  { name: "failed operands exactly once", count: 2, error: "EACCES", recursive: false, maxEntries: 2 },
] as const) {
  test(`chmod traversal budget charges ${scenario.name}`, async () => {
    const owner = createMemoryFuseFileSystem();
    await mkdirFusePath(owner, "/tree", { mode: 0o755 });
    const names = Array.from({ length: scenario.count }, (_, index) => String.fromCharCode(97 + index));
    for (const name of names) await writeFuseFile(owner, `/tree/${name}`, new Uint8Array(), { mode: 0o600 });
    const lookups: string[] = [];
    const references = new Map<Parameters<typeof owner.forget>[0], number>();
    const handles = new Set<Awaited<ReturnType<typeof owner.opendir>>>();
    const pageSizes: number[] = [];
    let opened = 0, mutations = 0;
    const fs = new Proxy(owner, { get(target, key) {
      if (key === "lookup") return async (...args: Parameters<typeof owner.lookup>) => {
        const name = new TextDecoder().decode(args[1]);
        lookups.push(name);
        if (name !== "tree" && scenario.error) throw new FsError(scenario.error, { syscall: "lookup", path: name });
        const entry = await owner.lookup(...args);
        references.set(entry.ino, (references.get(entry.ino) ?? 0) + 1);
        return entry;
      };
      if (key === "forget") return async (...args: Parameters<typeof owner.forget>) => {
        const count = references.get(args[0]) ?? 0;
        assert.ok(count >= args[1], "forget only acquired references");
        references.set(args[0], count - args[1]);
        return owner.forget(...args);
      };
      if (key === "setattr") return async (...args: Parameters<NonNullable<typeof owner.setattr>>) => {
        mutations++;
        return owner.setattr!(...args);
      };
      if (key === "opendir") return async (...args: Parameters<typeof owner.opendir>) => {
        const handle = await owner.opendir(...args);
        handles.add(handle);
        opened++;
        return handle;
      };
      if (key === "releasedir") return async (...args: Parameters<typeof owner.releasedir>) => {
        assert.ok(handles.delete(args[1]), "release each directory handle once");
        return owner.releasedir(...args);
      };
      if (key === "readdir") return async (...args: Parameters<typeof owner.readdir>) => {
        pageSizes.push(args[3]);
        return owner.readdir(args[0], args[1], args[2], 1, args[4]);
      };
      const value = Reflect.get(target, key, target);
      return typeof value === "function" ? value.bind(target) : value;
    } });
    const values = createCommandArguments(scenario.recursive ? ["-R", "755", "tree"] : ["755", ...names]);
    let stderr = "";
    const result = await createChmodCommand({ limits: { maxEntries: scenario.maxEntries } }).execute({
      command: "chmod", args: values.args, argumentValues: values, cwd: "/", env: {}, fs,
      stdin: toByteSource(""), signal: new AbortController().signal,
      stdout: { async write() { assert.fail("chmod must be silent without -v or -c"); } },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
    });
    const rootEntries = scenario.recursive ? 1 : 0;
    const admitted = Math.min(scenario.count, scenario.maxEntries - rootEntries);
    const exhausted = admitted < scenario.count;
    assert.equal(result.exitCode, scenario.error || exhausted ? 1 : 0);
    assert.equal(stderr.includes("EFBIG"), exhausted, stderr);
    assert.deepEqual(lookups, [...(scenario.recursive ? ["tree"] : []), ...names.slice(0, admitted)]);
    assert.equal(stderr.split("\n").filter(Boolean).length, (scenario.error ? admitted : 0) + (exhausted ? 1 : 0));
    assert.equal(mutations, rootEntries + (scenario.error ? 0 : admitted));
    assert.equal(pageSizes.length, scenario.recursive ? admitted + (exhausted ? 1 : 0) : 0);
    assert.ok(pageSizes.every(size => size >= 1 && size <= scenario.maxEntries));
    assert.equal(opened, rootEntries);
    assert.equal(handles.size, 0);
    assert.ok([...references.values()].every(count => count === 0), "release all successful lookups");
  });
}
