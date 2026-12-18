import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { mkdirFusePath, removeFusePath, statFusePath, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { FsError, toByteSource, type CommandContext } from "safe-bash-contracts";
import { createFindCommand } from "./index.js";

async function run(fs: CommandContext["fs"], args: string[], options: Partial<CommandContext> = {}) {
  let stdout = "", stderr = "";
  const result = await createFindCommand().execute({
    command: "find", args, cwd: "/", env: {}, fs, stdin: toByteSource(""), signal: new AbortController().signal,
    stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
    stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }, ...options,
  });
  return { ...result, stdout, stderr };
}

for (const [options, ignored] of [
  [[], false],
  [["-ignore_readdir_race"], true],
  [["-ignore_readdir_race", "-noignore_readdir_race"], false],
  [["-noignore_readdir_race", "-ignore_readdir_race"], true],
] as const) {
  for (const phase of ["stat", "delete"] as const) {
    test(`find ${phase} race: ${options.join(" ") || "default"}`, async t => {
      const fs = createMemoryFuseFileSystem();
      t.after(() => fs.destroy());
      await mkdirFusePath(fs, "/d");
      for (const name of ["a", "b"]) await writeFuseFile(fs, `/d/${name}`, new Uint8Array(1));
      const lookup = t.mock.method(fs, "lookup");
      const forget = t.mock.method(fs, "forget");
      const releasedir = fs.releasedir.bind(fs);
      const listing = t.mock.method(fs, "releasedir", async (...args: Parameters<typeof releasedir>) => {
        await releasedir(...args);
        if (phase === "stat") await removeFusePath(fs, "/d/a");
      });
      const unlink = fs.unlink!.bind(fs);
      const deletions = t.mock.fn(async (...args: Parameters<typeof unlink>) => {
        if (phase === "delete" && new TextDecoder().decode(args[1]) === "a") await unlink(...args);
        return unlink(...args);
      });
      fs.unlink = deletions;
      let live = 0;
      const result = await run(fs, ["/d", "-mindepth", "1", "-delete", "-print", ...options], {
        memoryBudget: { reserve(bytes) { live += bytes; return () => { live -= bytes; }; } },
      });
      assert.equal(result.exitCode, ignored ? 0 : 1, result.stderr);
      assert.equal(result.stdout, phase === "delete" && ignored ? "/d/a\n/d/b\n" : "/d/b\n");
      if (ignored) assert.equal(result.stderr, "");
      else assert.match(result.stderr, /ENOENT/u);
      assert.equal(listing.mock.callCount(), 1, "read the directory once without rescanning");
      assert.equal(deletions.mock.callCount(), 2, "no deletion retry");
      const successfulLookups = lookup.mock.calls.filter(call => call.error === undefined && call.result !== undefined);
      // Rejected async lookups have a Promise result; count only references actually acquired.
      const acquired = await Promise.all(successfulLookups.map(call => Promise.resolve(call.result).then(() => 1, () => 0)));
      assert.equal(forget.mock.callCount(), acquired.reduce((sum, value) => sum + value, 0));
      assert.equal(live, 0, "release all memory after races");
      await assert.rejects(statFusePath(fs, "/d/a"), { code: "ENOENT" });
      await assert.rejects(statFusePath(fs, "/d/b"), { code: "ENOENT" });
    });
  }
}

for (const code of ["EACCES", "EIO", "ENOTDIR"] as const) {
  for (const phase of ["stat", "delete"] as const) {
    test(`find race suppression preserves ${phase} ${code}`, async t => {
      const fs = createMemoryFuseFileSystem();
      t.after(() => fs.destroy());
      await mkdirFusePath(fs, "/d");
      for (const name of ["a", "b"]) await writeFuseFile(fs, `/d/${name}`, new Uint8Array(1));
      if (phase === "stat") {
        const lookup = fs.lookup.bind(fs);
        fs.lookup = async (...args) => {
          if (new TextDecoder().decode(args[1]) === "a") throw new FsError(code);
          return lookup(...args);
        };
      } else {
        const unlink = fs.unlink!.bind(fs);
        fs.unlink = async (...args) => {
          if (new TextDecoder().decode(args[1]) === "a") throw new FsError(code);
          return unlink(...args);
        };
      }
      const result = await run(fs, ["/d", "-mindepth", "1", "-ignore_readdir_race", "-delete", "-print"]);
      assert.equal(result.exitCode, 1);
      assert.match(result.stderr, new RegExp(code));
      assert.equal(result.stdout, "/d/b\n");
      assert.equal((await statFusePath(fs, "/d")).type, "directory");
    });
  }
}

test("find ignores missing starting points but not missing reference operands", async t => {
  const fs = createMemoryFuseFileSystem();
  t.after(() => fs.destroy());
  assert.deepEqual(await run(fs, ["/missing", "-ignore_readdir_race"]), { exitCode: 0, stdout: "", stderr: "" });
  const result = await run(fs, ["/", "-ignore_readdir_race", "-newer", "/missing"]);
  assert.equal(result.exitCode, 1);
  assert.match(result.stderr, /ENOENT/u);
});

test("find does not suppress ENOENT from an output sink", async t => {
  const fs = createMemoryFuseFileSystem();
  t.after(() => fs.destroy());
  const result = await run(fs, ["/", "-ignore_readdir_race", "-print"], {
    stdout: { async write() { throw new FsError("ENOENT"); } },
  });
  assert.equal(result.exitCode, 1);
  assert.match(result.stderr, /ENOENT/u);
});

for (const phase of ["stat", "delete"] as const) {
  test(`find preserves cancellation during ${phase} even with an ENOENT reason`, async t => {
    const fs = createMemoryFuseFileSystem();
    t.after(() => fs.destroy());
    await writeFuseFile(fs, "/a", new Uint8Array());
    const controller = new AbortController();
    const reason = new FsError("ENOENT");
    fs[phase === "stat" ? "lookup" : "unlink"] = async () => { controller.abort(reason); throw reason; };
    let live = 0;
    await assert.rejects(run(fs, ["/a", "-ignore_readdir_race", "-delete"], {
      signal: controller.signal,
      memoryBudget: { reserve(bytes) { live += bytes; return () => { live -= bytes; }; } },
    }), error => error === reason);
    assert.equal(live, 0);
  });
}
