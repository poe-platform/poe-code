import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { mkdirFusePath, statFusePath, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createCommandArguments, FsError, toByteSource } from "safe-bash-contracts";
import { createChmodCommand } from "./index.js";

for (const recursive of [false, true]) {
  for (const suffix of [1, 3]) test(`chmod stops after EPIPE with ${suffix} later ${recursive ? "nested siblings" : "operands"}`, async () => {
    const owner = createMemoryFuseFileSystem();
    if (recursive) {
      // Removing permissions defers directory changes until after their children.
      await mkdirFusePath(owner, "/tree", { mode: 0o777 });
      await mkdirFusePath(owner, "/tree/nested", { mode: 0o777 });
    }
    const paths = Array.from({ length: suffix + 1 }, (_, index) => `${recursive ? "/tree/nested" : ""}/${index}`);
    for (const path of [...paths, "/later"]) await writeFuseFile(owner, path, new Uint8Array(), { mode: 0o600 });
    if (recursive) await writeFuseFile(owner, "/tree/sibling", new Uint8Array(), { mode: 0o600 });
    let closed = false, references = 0, handles = 0, writes = 0;
    const afterFailure: string[] = [];
    const fs = new Proxy(owner, { get(target, key) {
      if (key === "lookup") return async (...args: Parameters<typeof owner.lookup>) => {
        if (closed) afterFailure.push("lookup");
        const entry = await owner.lookup(...args);
        references++;
        return entry;
      };
      if (key === "forget") return async (...args: Parameters<typeof owner.forget>) => {
        references -= args[1];
        return owner.forget(...args);
      };
      if (key === "opendir") return async (...args: Parameters<typeof owner.opendir>) => {
        if (closed) afterFailure.push("opendir");
        const handle = await owner.opendir(...args);
        handles++;
        return handle;
      };
      if (key === "releasedir") return async (...args: Parameters<typeof owner.releasedir>) => {
        handles--;
        return owner.releasedir(...args);
      };
      const value = Reflect.get(target, key, target);
      if (typeof value !== "function") return value;
      return (...args: unknown[]) => {
        if (closed) afterFailure.push(String(key));
        return Reflect.apply(value, target, args);
      };
    } });
    const values = createCommandArguments([recursive ? "-Rv" : "-v", "755", ...(recursive ? ["/tree"] : paths), "/later"]);
    const controller = new AbortController();
    let stderr = "";
    const result = await createChmodCommand().execute({
      command: "chmod", args: values.args, argumentValues: values, cwd: "/", env: {}, fs,
      stdin: toByteSource(""), signal: controller.signal,
      stdout: { async write() {
        writes++;
        if (closed) afterFailure.push("stdout.write");
        closed = true;
        throw new FsError("EPIPE");
      } },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
    });
    assert.equal((await statFusePath(owner, paths[0]!)).mode! & 0o777, 0o755);
    for (const path of [...paths.slice(1), "/later", ...(recursive ? ["/tree/sibling"] : [])]) {
      assert.equal((await statFusePath(owner, path)).mode! & 0o777, 0o600, path);
    }
    if (recursive) for (const path of ["/tree", "/tree/nested"]) {
      assert.equal((await statFusePath(owner, path)).mode! & 0o777, 0o777, path);
    }
    assert.deepEqual(afterFailure, []);
    assert.equal(writes, 1);
    assert.equal(stderr, "");
    assert.equal(result.exitCode, 141);
    assert.equal(controller.signal.aborted, false);
    assert.equal(references, 0);
    assert.equal(handles, 0);
  });
}

for (const recursive of [false, true]) test(`chmod continues after EPERM for ${recursive ? "nested siblings" : "operands"}`, async () => {
  const owner = createMemoryFuseFileSystem();
  if (recursive) await mkdirFusePath(owner, "/tree", { mode: 0o777 });
  const paths = recursive ? ["/tree/a", "/tree/b"] : ["/a", "/b"];
  for (const path of paths) await writeFuseFile(owner, path, new Uint8Array(), { mode: 0o600 });
  let fileChanges = 0;
  const fs = new Proxy(owner, { get(target, key) {
    if (key === "setattr") return async (...args: Parameters<NonNullable<typeof owner.setattr>>) => {
      if ((await owner.getattr(args[0])).type === "file" && fileChanges++ === 0) throw new FsError("EPERM");
      return owner.setattr!(...args);
    };
    const value = Reflect.get(target, key, target);
    return typeof value === "function" ? value.bind(target) : value;
  } });
  const values = createCommandArguments([...(recursive ? ["-R"] : []), "755", ...(recursive ? ["/tree"] : paths)]);
  let stderr = "";
  const result = await createChmodCommand().execute({
    command: "chmod", args: values.args, argumentValues: values, cwd: "/", env: {}, fs,
    stdin: toByteSource(""), signal: new AbortController().signal,
    stdout: { async write() {} },
    stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
  });
  assert.equal(result.exitCode, 1);
  assert.ok(stderr.includes("EPERM"), stderr);
  assert.equal((await statFusePath(owner, paths[0]!)).mode! & 0o777, 0o600);
  assert.equal((await statFusePath(owner, paths[1]!)).mode! & 0o777, 0o755);
});
