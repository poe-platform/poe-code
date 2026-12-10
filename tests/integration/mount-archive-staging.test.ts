import assert from "node:assert/strict";
import { test, vi } from "vitest";
import { createMemoryFuseFileSystem, createMountFuseFileSystem, createReadOnlyFuseFileSystem, mkdirFusePath, readFuseDirectory, readFuseFile, renameFusePath, statFusePath, writeFuseFile, type FuseFileSystem } from "@poe-code/safe-fs/core";
import { createTarCommand } from "safe-bash-command-tar";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";

async function tar(fs: FuseFileSystem, args: string[]) {
  const values = createCommandArguments(args);
  let stderr = "";
  const result = await createTarCommand().execute({
    command: "tar", args: values.args, argumentValues: values, cwd: "/", env: {}, fs,
    stdin: toByteSource(""), stdout: { async write() {} },
    stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
    signal: new AbortController().signal,
  });
  return { ...result, stderr };
}

for (const nested of [false, true]) for (const replaceAncestor of [false, true]) {
  test(`tar extracts with read-only system skills: nested=${nested}, ancestor replacement=${replaceAncestor}`, async () => {
    const skills = createMemoryFuseFileSystem();
    await mkdirFusePath(skills, "/source/sub", { recursive: true });
    const payload = new TextEncoder().encode("archive payload");
    await writeFuseFile(skills, "/source/sub/file", payload);
    const created = await tar(skills, ["-cf", "/input.tar", "-C", "/source", "sub"]);
    assert.equal(created.exitCode, 0, created.stderr);
    const archive = await readFuseFile(skills, "/input.tar");
    const root = createMemoryFuseFileSystem();
    if (nested) await mkdirFusePath(root, "/skills");
    const writable = nested ? createMemoryFuseFileSystem() : root;
    await mkdirFusePath(writable, "/work");
    let publications = 0;
    const publish = writable.publish!.bind(writable);
    vi.spyOn(writable, "publish").mockImplementation(async (...args) => {
      publications++;
      if (replaceAncestor) {
        await renameFusePath(writable, "/work/sub", "/work/old");
        await mkdirFusePath(writable, "/work/sub");
      }
      return publish(...args);
    });
    const fs = createMountFuseFileSystem([
      { path: "/", core: root, readOnly: false },
      { path: "/skills/.system", core: createReadOnlyFuseFileSystem(skills), readOnly: false },
      ...(nested ? [{ path: "/skills/user", core: writable, readOnly: false }] : []),
    ]);
    const result = await tar(fs, ["-xf", "/skills/.system/input.tar", "-C", nested ? "/skills/user/work" : "/work"]);
    assert.equal(publications, 1, result.stderr);
    assert.equal(result.exitCode, replaceAncestor ? 2 : 0, result.stderr);
    if (replaceAncestor) {
      await assert.rejects(statFusePath(writable, "/work/sub/file", { followFinal: false }), { code: "ENOENT" });
      assert.deepEqual(await readFuseDirectory(writable, "/work/old"), []);
      assert.deepEqual(await readFuseDirectory(writable, "/work/sub"), []);
    } else {
      assert.equal(result.stderr, "");
      assert.deepEqual(await readFuseFile(writable, "/work/sub/file"), payload);
      assert.deepEqual((await readFuseDirectory(writable, "/work/sub")).map(entry => new TextDecoder().decode(entry.name)), ["file"]);
    }
    assert.deepEqual(await readFuseFile(skills, "/input.tar"), archive);
  });
}
