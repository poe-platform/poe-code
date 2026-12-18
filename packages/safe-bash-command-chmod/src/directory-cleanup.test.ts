import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { mkdirFusePath, statFusePath, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createCommandArguments, FsError, toByteSource } from "safe-bash-contracts";
import { createChmodCommand, type ChmodLimits } from "./index.js";

for (const scenario of ["depth", "entries", "output", "pipe", "cancel", "cleanup-only", "depth-only"] as const) {
  for (const suffix of [1, 3]) test(`chmod preserves ${scenario} with ${suffix} later operands during directory cleanup`, async () => {
    const owner = createMemoryFuseFileSystem();
    // Defer the directory's mode change so output failures occur inside traversal.
    await mkdirFusePath(owner, "/tree", { mode: 0o777 });
    await writeFuseFile(owner, "/tree/file", new Uint8Array(), { mode: 0o600 });
    const later = Array.from({ length: suffix }, (_, index) => `other${index}`);
    for (const name of later) await writeFuseFile(owner, `/${name}`, new Uint8Array(), { mode: 0o600 });
    const controller = new AbortController();
    const cancellation = new Error("cancel traversal");
    const references = new Map<Parameters<typeof owner.forget>[0], number>();
    const lookups: string[] = [], mutations: string[] = [];
    const handles = new Set<Awaited<ReturnType<typeof owner.opendir>>>();
    let releases = 0;
    const fs = new Proxy(owner, { get(target, key) {
      if (key === "lookup") return async (...args: Parameters<typeof owner.lookup>) => {
        lookups.push(new TextDecoder().decode(args[1]));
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
        mutations.push((await owner.getattr(args[0])).type);
        return owner.setattr!(...args);
      };
      if (key === "opendir") return async (...args: Parameters<typeof owner.opendir>) => {
        const handle = await owner.opendir(...args);
        handles.add(handle);
        return handle;
      };
      if (key === "readdir") return async (...args: Parameters<typeof owner.readdir>) => {
        const page = await owner.readdir(...args);
        if (scenario === "cancel") controller.abort(cancellation);
        return page;
      };
      if (key === "releasedir") return async (...args: Parameters<typeof owner.releasedir>) => {
        releases++;
        assert.ok(handles.delete(args[1]), "release each handle exactly once");
        await owner.releasedir(...args);
        if (scenario !== "depth-only") throw new FsError("EIO", { syscall: "releasedir" });
      };
      const value = Reflect.get(target, key, target);
      return typeof value === "function" ? value.bind(target) : value;
    } });
    const limits: Partial<ChmodLimits> = scenario === "depth" || scenario === "depth-only" ? { maxDepth: 0 }
      : scenario === "entries" ? { maxEntries: 1 } : scenario === "output" ? { maxOutputBytes: 1 } : {};
    const values = createCommandArguments(["-R", ...(scenario === "output" || scenario === "pipe" ? ["-v"] : []), "755", "tree", ...later]);
    let stderr = "";
    const execution = createChmodCommand({ limits }).execute({
      command: "chmod", args: values.args, argumentValues: values, cwd: "/", env: {}, fs,
      stdin: toByteSource(""), signal: controller.signal,
      stdout: { async write() {
        if (scenario === "pipe") throw new FsError("EPIPE");
        assert.fail("no output should be written");
      } },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
    });
    if (scenario === "cancel") {
      await assert.rejects(async () => execution, error => error === cancellation);
      assert.equal(stderr, "");
    } else {
      const result = await execution;
      assert.equal(result.exitCode, scenario === "pipe" ? 141 : 1);
      if (scenario === "pipe") assert.equal(stderr, "");
      else {
        assert.ok(stderr.includes(scenario === "cleanup-only" ? "EIO" : "EFBIG"), stderr);
        assert.equal(stderr.split("\n").filter(Boolean).length, 1);
      }
    }
    const visitedChild = scenario === "output" || scenario === "pipe" || scenario === "cleanup-only";
    assert.deepEqual(lookups, ["tree", ...(visitedChild ? ["file"] : []), ...(scenario === "cleanup-only" ? later : [])]);
    assert.deepEqual(mutations, [...(visitedChild ? ["file"] : []), ...(scenario === "cleanup-only" ? later.map(() => "file") : [])]);
    for (const name of later) {
      assert.equal((await statFusePath(owner, `/${name}`)).mode! & 0o777, scenario === "cleanup-only" ? 0o755 : 0o600);
    }
    assert.equal(releases, 1);
    assert.equal(handles.size, 0);
    assert.ok([...references.values()].every(count => count === 0), "forget every retained reference");
    await owner.destroy();
  });
}
