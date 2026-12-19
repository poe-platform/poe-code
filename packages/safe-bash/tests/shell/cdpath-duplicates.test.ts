import assert from "node:assert/strict";
import { test } from "node:test";
import { mkdirFusePath } from "@poe-code/safe-fs/runtime-core";
import { Shell } from "../../src/shell/shell.js";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";

for (const mode of ["-L", "-P"]) {
  test(`cd ${mode} probes distinct absolute CDPATH misses once`, async t => {
    const counts: number[][] = [];
    for (const distinct of [1, 2]) {
      const row: number[] = [];
      for (const copies of [1, 64]) {
        const fs = createMemoryFuseFileSystem();
        const prefix = "/d".repeat(32);
        await mkdirFusePath(fs, prefix, { recursive: true });
        for (const path of ["/first/job", "/last/job"]) await mkdirFusePath(fs, path, { recursive: true });
        let lookups = 0;
        let retained = 0;
        const shell = new Shell({ fs: {
          ...fs,
          lookup: async (...args) => {
            lookups++;
            const entry = await fs.lookup(...args);
            retained++;
            return entry;
          },
          forget: async (ino, count) => { retained -= count; await fs.forget(ino, count); },
        } });
        try {
          const misses = Array.from({ length: copies * distinct }, (_, index) => `${prefix}/missing${index % distinct}`);
          const result = await shell.createSession().exec(`CDPATH=${[...misses, "/first", "/last"].join(":")}; cd ${mode} job`);
          assert.equal(result.exitCode, 0, result.stderr);
          assert.equal(result.stderr, "");
          assert.equal(result.stdout, "/first/job\n");
          assert.equal(result.state?.cwd, "/first/job");
          row.push(lookups);
        } finally { await shell.dispose(); }
        assert.equal(retained, 0);
      }
      counts.push(row);
    }
    t.diagnostic(`lookups [one copy, 64 copies] per distinct candidate count: ${JSON.stringify(counts)}`);
    assert.deepEqual(counts.map(row => row[1]! - row[0]!), [0, 0]);
    assert.equal(counts[1]![0]! - counts[0]![0]!, 33);
  });
}

test("duplicate CDPATH misses expire before the next cd", async t => {
  const fs = createMemoryFuseFileSystem();
  await mkdirFusePath(fs, "/last/job", { recursive: true });
  const shell = new Shell({ fs, env: { CDPATH: "/first:/missing:/first:/last" } });
  t.after(() => shell.dispose());
  const session = shell.createSession();
  assert.equal((await session.exec("cd job")).stdout, "/last/job\n");
  await mkdirFusePath(fs, "/first/job", { recursive: true });
  const result = await session.exec("cd job");
  assert.equal(result.exitCode, 0);
  assert.equal(result.stderr, "");
  assert.equal(result.stdout, "/first/job\n");
});

for (const tracked of [true, false]) {
  for (const mutateAt of ["first", "trigger"]) {
    test(`duplicate CDPATH observes ${tracked ? "tracked" : "opaque"} mutation during ${mutateAt}`, async t => {
      const backing = createMemoryFuseFileSystem();
      const fs = tracked ? backing : new Proxy(backing, {
        get(target, key) { return key === "metadataRevision" ? undefined : Reflect.get(target, key); },
      });
      let changed = false;
      const lookup = backing.lookup.bind(backing);
      t.mock.method(backing, "lookup", async (...args: Parameters<typeof lookup>) => {
        try { return await lookup(...args); }
        catch (error) {
          if (!changed && new TextDecoder().decode(args[1]) === mutateAt) {
            changed = true;
            await mkdirFusePath(backing, "/first/job", { recursive: true });
          }
          throw error;
        }
      });
      const shell = new Shell({ fs, env: { CDPATH: "/first:/trigger:/first" } });
      shell.use((_command, next) => next());
      t.after(() => shell.dispose());
      const result = await shell.exec("cd job");
      assert.equal(changed, true);
      assert.equal(result.exitCode, 0, result.stderr);
      assert.equal(result.stderr, "");
      assert.equal(result.stdout, "/first/job\n");
    });
  }
}

test("CDPATH miss reuse keeps distinct raw paths that normalize identically", async t => {
  const fs = createMemoryFuseFileSystem();
  await mkdirFusePath(fs, "/first/job", { recursive: true });
  const shell = new Shell({ fs, env: { CDPATH: "/first/missing/..:/first/missing/..:/first" } });
  t.after(() => shell.dispose());
  const result = await shell.exec("cd job");
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stderr, "");
  assert.equal(result.stdout, "/first/job\n");
});

test("duplicate CDPATH retains input, candidate and work limits", async t => {
  const fs = createMemoryFuseFileSystem();
  await mkdirFusePath(fs, "/hit/job", { recursive: true });
  const shell = new Shell({ fs, env: { CDPATH: "/a:/a:/hit" } });
  t.after(() => shell.dispose());
  for (const [limits, diagnostic] of [
    [{ maxCdPathComponents: 2 }, "CDPATH component limit exceeded"],
    [{ maxCdPathBytes: 9 }, "CDPATH byte limit exceeded"],
    [{ maxCdWork: 10 }, "helper work limit exceeded"],
    [{ maxCdProbes: 1 }, "probe limit exceeded"],
  ] as const) {
    const result = await shell.exec("cd job", { limits });
    assert.equal(result.exitCode, 1);
    assert.equal(result.stdout, "");
    assert.equal(result.stderr, `shell: line 1: cd: ${diagnostic}\n`);
  }
  const failed = await shell.exec("CDPATH=/a:/a; cd missing");
  assert.equal(failed.exitCode, 1);
  assert.equal(failed.stdout, "");
  assert.equal(failed.stderr, "shell: line 1: cd: missing: No such file or directory\n");
});
