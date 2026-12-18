import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { mkdirFusePath, readFuseFile, statFusePath, writeFuseFile, type FuseFileSystem, type FuseInode } from "@poe-code/safe-fs/runtime-core";
import { toByteSource } from "safe-bash-contracts";
import { createCpCommand, type CpLimits } from "./index.js";

async function fixture() {
  const fs = createMemoryFuseFileSystem();
  for (const directory of ["/s", "/d", "/s/nested", "/d/nested"]) await mkdirFusePath(fs, directory);
  for (const suffix of ["", "/nested"]) {
    await writeFuseFile(fs, `/s${suffix}/missing`, new TextEncoder().encode("new"));
    await writeFuseFile(fs, `/s${suffix}/existing`, new TextEncoder().encode("replace"));
    await writeFuseFile(fs, `/d${suffix}/existing`, new TextEncoder().encode("keep"));
  }
  return fs;
}

async function execute(fs: FuseFileSystem, args: string[], limits: Partial<CpLimits> = {}, signal = new AbortController().signal) {
  let stderr = "";
  const result = await createCpCommand({ limits }).execute({
    command: "cp", args: [...args, "/s", "/d"], fs, cwd: "/", env: {}, signal,
    stdin: toByteSource(""), stdout: { async write() {} },
    stderr: { async write(chunk) { stderr += new TextDecoder().decode(chunk); } },
  });
  return { ...result, stderr };
}

for (const args of [["-RTn"], ["-RT", "--no-clobber"], ["-RT", "--update=none"]]) {
  test(`cp ${args.join(" ")} fills existing directories without reading or replacing existing files`, async () => {
    const backing = await fixture();
    const skipped = new Set<FuseInode>();
    const fs: FuseFileSystem = { ...backing,
      async lookup(...args) {
        const entry = await backing.lookup(...args);
        if (new TextDecoder().decode(args[1]) === "existing") skipped.add(entry.ino);
        return entry;
      },
      async open(...args) {
        assert.ok(!skipped.has(args[0]), "skipped files must not be opened");
        return backing.open(...args);
      },
    };
    try {
      const result = await execute(fs, args);
      assert.equal(result.exitCode, 0, result.stderr);
      assert.equal(result.stderr, "");
      for (const suffix of ["", "/nested"]) {
        assert.deepEqual(await readFuseFile(backing, `/d${suffix}/missing`), new TextEncoder().encode("new"));
        assert.deepEqual(await readFuseFile(backing, `/d${suffix}/existing`), new TextEncoder().encode("keep"));
      }
    } finally { await backing.destroy(); }
  });
}

for (const limits of [{ maxDirectoryEntries: 2 }, { maxRecursiveDirectoryDepth: 0 }]) {
  test(`cp no-clobber retains recursive limits: ${JSON.stringify(limits)}`, async () => {
    let ordinary;
    for (const args of [["-RT"], ["-RTn"], ["-RT", "--no-clobber"], ["-RT", "--update=none"]]) {
      const fs = await fixture();
      try {
        const result = await execute(fs, args, limits);
        assert.equal(result.exitCode, 1);
        assert.ok(result.stderr.includes("maxDirectoryEntries" in limits ? "EFBIG" : "ELOOP"), result.stderr);
        ordinary ??= result;
        assert.deepEqual(result, ordinary);
        for (const suffix of "maxDirectoryEntries" in limits ? ["", "/nested"] : ["/nested"]) {
          await assert.rejects(statFusePath(fs, `/d${suffix}/missing`), { code: "ENOENT" });
          assert.deepEqual(await readFuseFile(fs, `/d${suffix}/existing`), new TextEncoder().encode("keep"));
        }
      } finally { await fs.destroy(); }
    }
  });
}

for (const phase of ["preflight", "copy"]) {
  test(`cp no-clobber cancels ${phase} traversal and releases entries and directory handles`, async () => {
    const backing = await fixture();
    const sources = new Set<FuseInode>();
    const controller = new AbortController();
    const reason = new Error("stop recursive copy");
    let outstanding = 0, handles = 0, visits = 0, afterAbort = 0;
    const fs: FuseFileSystem = { ...backing,
      async lookup(...args) {
        if (controller.signal.aborted) afterAbort++;
        const entry = await backing.lookup(...args);
        if (new TextDecoder().decode(args[1]) === "s") sources.add(entry.ino);
        outstanding++;
        return entry;
      },
      async forget(...args) {
        outstanding -= args[1];
        return backing.forget(...args);
      },
      async opendir(...args) {
        const handle = await backing.opendir(...args);
        handles++;
        if (sources.has(args[0])) visits++;
        return handle;
      },
      async readdir(...args) {
        const page = await backing.readdir(...args);
        if (sources.has(args[0]) && visits === (phase === "preflight" ? 1 : 2)) controller.abort(reason);
        return page;
      },
      async releasedir(...args) {
        handles--;
        return backing.releasedir(...args);
      },
    };
    delete fs.readdirChild;
    try {
      await assert.rejects(execute(fs, ["-RTn"], undefined, controller.signal), error => error === reason);
      assert.equal(outstanding, 0, "all retained entries must be released");
      assert.equal(handles, 0, "all directory handles must be released");
      assert.equal(afterAbort, 0, "cancellation must stop traversal");
      await assert.rejects(statFusePath(backing, "/d/missing"), { code: "ENOENT" });
    } finally { await backing.destroy(); }
  });
}
