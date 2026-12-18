import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { mkdirFusePath, statFusePath, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createCommandArguments, FsError, toByteSource } from "safe-bash-contracts";
import { createChmodCommand, type ChmodLimits } from "./index.js";

// Recorded GNU coreutils 9.5 behavior: a failed directory chmod does not
// prevent recursive descent, including when -f suppresses the diagnostic.
for (const scenario of ["denied", "quiet", "success", "unreadable", "entries", "depth", "cancel-setattr", "cancel-readdir"] as const) {
  test(`recursive chmod releases resources after ${scenario}`, async () => {
    const owner = createMemoryFuseFileSystem();
    await mkdirFusePath(owner, "/tree", { mode: 0o755 });
    await writeFuseFile(owner, "/tree/file", Uint8Array.of(1), { mode: 0o600 });
    const controller = new AbortController();
    const cancellation = new Error("cancel traversal");
    const references = new Map<Parameters<typeof owner.forget>[0], number>();
    const handles = new Set<Awaited<ReturnType<typeof owner.opendir>>>();
    const mutations: string[] = [];
    const pageSizes: number[] = [];
    let opened = 0;
    const fs = new Proxy(owner, { get(target, key) {
      if (key === "lookup") return async (...args: Parameters<typeof owner.lookup>) => {
        const entry = await owner.lookup(...args);
        references.set(entry.ino, (references.get(entry.ino) ?? 0) + 1);
        return entry;
      };
      if (key === "forget") return async (...args: Parameters<typeof owner.forget>) => {
        const count = references.get(args[0]) ?? 0;
        assert.ok(count >= args[1], "release only acquired lookup references");
        references.set(args[0], count - args[1]);
        return owner.forget(...args);
      };
      if (key === "setattr") return async (...args: Parameters<NonNullable<typeof owner.setattr>>) => {
        const attr = await owner.getattr(args[0]);
        mutations.push(attr.type);
        if (attr.type === "directory" && scenario !== "success") {
          if (scenario === "cancel-setattr") controller.abort(cancellation);
          throw new FsError("EPERM", { syscall: "chmod", path: "/tree" });
        }
        return owner.setattr!(...args);
      };
      if (key === "opendir") return async (...args: Parameters<typeof owner.opendir>) => {
        if (scenario === "unreadable") throw new FsError("EACCES", { syscall: "opendir", path: "/tree" });
        const handle = await owner.opendir(...args);
        handles.add(handle);
        opened++;
        return handle;
      };
      if (key === "releasedir") return async (...args: Parameters<typeof owner.releasedir>) => {
        assert.ok(handles.delete(args[1]), "release each acquired handle exactly once");
        return owner.releasedir(...args);
      };
      if (key === "readdir") return async (...args: Parameters<typeof owner.readdir>) => {
        pageSizes.push(args[3]);
        const page = await owner.readdir(...args);
        if (scenario === "cancel-readdir") controller.abort(cancellation);
        return page;
      };
      const value = Reflect.get(target, key, target);
      return typeof value === "function" ? value.bind(target) : value;
    } });
    const values = createCommandArguments(["-R", ...(scenario === "quiet" ? ["-f"] : []), "a+w", "tree"]);
    const limits: Partial<ChmodLimits> = scenario === "entries" ? { maxEntries: 1 } : scenario === "depth" ? { maxDepth: 0 } : {};
    let stderr = "";
    const execution = createChmodCommand({ limits }).execute({
      command: "chmod", args: values.args, argumentValues: values, cwd: "/", env: {}, fs,
      stdin: toByteSource(""), signal: controller.signal,
      stdout: { async write() { assert.fail("chmod without -v or -c must be silent"); } },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
    });
    try {
      if (scenario === "cancel-setattr" || scenario === "cancel-readdir") {
        await assert.rejects(async () => execution, error => error === cancellation);
      } else {
        const result = await execution;
        assert.equal(result.exitCode, scenario === "success" ? 0 : 1);
        if (scenario === "success" || scenario === "quiet") assert.equal(stderr, "");
        else assert.ok(stderr.includes("EPERM"), stderr);
        if (scenario === "unreadable") assert.ok(stderr.includes("EACCES"), stderr);
        if (scenario === "entries" || scenario === "depth") assert.ok(stderr.includes("metadata traversal limit"), stderr);
      }
      const descended = scenario === "denied" || scenario === "quiet" || scenario === "success";
      assert.equal((await statFusePath(owner, "/tree/file")).mode! & 0o777, descended ? 0o622 : 0o600);
      assert.equal((await statFusePath(owner, "/tree")).mode! & 0o777, scenario === "success" ? 0o777 : 0o755);
      assert.deepEqual(mutations, descended ? ["directory", "file"] : ["directory"]);
      assert.equal(opened, scenario === "cancel-setattr" || scenario === "unreadable" ? 0 : 1);
      assert.ok(pageSizes.every(size => size > 0 && size <= 128));
      if (scenario === "entries") assert.deepEqual(pageSizes, [1]);
    } finally {
      assert.equal(handles.size, 0);
      assert.ok([...references.values()].every(count => count === 0), "release every acquired lookup reference");
    }
  });
}
