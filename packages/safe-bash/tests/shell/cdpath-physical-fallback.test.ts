import assert from "node:assert/strict";
import { test } from "node:test";
import { mkdirFusePath, removeFusePath, resolveFusePath, symlinkFusePath } from "@poe-code/safe-fs/runtime-core";
import { Shell } from "../../src/shell/shell.js";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";

test("physical cwd fallback does not replay absolute CDPATH misses", async t => {
  const fs = createMemoryFuseFileSystem();
  await mkdirFusePath(fs, "/real");
  await symlinkFusePath(fs, "/real", "/link");
  const prefix = "/d".repeat(24);
  await mkdirFusePath(fs, prefix, { recursive: true });
  let lookups = 0;
  let forgets = 0;
  let retained = 0;
  const shell = new Shell({ fs: {
    ...fs,
    lookup: async (...args) => {
      lookups++;
      const entry = await fs.lookup(...args);
      retained++;
      return entry;
    },
    forget: async (ino, count) => { forgets++; retained -= count; await fs.forget(ino, count); },
  } });
  const costs: number[][] = [];
  try {
    for (const cwd of ["/real", "/link"]) {
      const counts: number[][] = [];
      for (const misses of [0, 100]) {
        const cdpath = Array.from({ length: misses }, (_, index) => `${prefix}/p${index}`).join(":");
        lookups = forgets = 0;
        const result = await shell.createSession().exec(`cd ${cwd} && CDPATH=${cdpath}; cd absent`);
        assert.equal(result.exitCode, 1);
        assert.equal(result.stdout, "");
        assert.equal(result.state?.variables?.PWD, cwd);
        assert.equal(result.stderr, "shell: line 1: cd: absent: No such file or directory\n");
        counts.push([lookups, forgets]);
      }
      costs.push(counts[1]!.map((count, index) => count - counts[0]![index]!));
    }
  } finally { await shell.dispose(); }
  assert.equal(retained, 0);
  t.diagnostic(`absolute search costs [lookups, forgets]: ${JSON.stringify(costs)}`);
  // The physical retry also borrows its cwd once for the original operand.
  assert.deepEqual(costs, [[2500, 2400], [2501, 2401]]);
});

for (const [cdpath, destination, stdout] of [
  ["/absolute:second:first", "/real/second/job", "second/job\n"],
  ["/absolute::second", "/real/job", ""],
  ["/absolute:missing", "/real/job", ""],
  ["first:/hit:second", "/hit/job", "/hit/job\n"],
] as const) {
  test(`physical cwd fallback preserves mixed CDPATH order: ${cdpath}`, async t => {
    const fs = createMemoryFuseFileSystem();
    for (const path of ["/real/first/job", "/real/second/job", "/real/job", "/absolute", "/hit/job"]) {
      await mkdirFusePath(fs, path, { recursive: true });
    }
    await symlinkFusePath(fs, "/real", "/link");
    const shell = new Shell({ fs });
    t.after(() => shell.dispose());
    const session = shell.createSession();
    assert.equal((await session.exec("cd /link")).exitCode, 0);
    await removeFusePath(fs, "/link");
    const result = await session.exec(`CDPATH=${cdpath}; cd job`);
    assert.equal(result.exitCode, 0);
    assert.equal(result.stderr, "");
    assert.equal(result.stdout, stdout);
    assert.equal(result.state?.cwd, destination);
    assert.equal(result.state?.variables?.PWD, destination);
    assert.equal(result.state?.variables?.OLDPWD, "/link");
  });
}

test("absolute CDPATH misses do not survive symlink retargeting between commands", async t => {
  const fs = createMemoryFuseFileSystem();
  for (const path of ["/real", "/empty", "/filled/job"]) await mkdirFusePath(fs, path, { recursive: true });
  await symlinkFusePath(fs, "/real", "/link");
  await symlinkFusePath(fs, "/empty", "/search");
  const shell = new Shell({ fs });
  t.after(() => shell.dispose());
  const session = shell.createSession();
  const failed = await session.exec("cd /link; CDPATH=/search; cd job");
  assert.equal(failed.exitCode, 1);
  assert.equal(failed.stdout, "");
  assert.equal(failed.stderr, "shell: line 1: cd: job: No such file or directory\n");
  assert.equal(failed.state?.variables?.PWD, "/link");
  await removeFusePath(fs, "/search");
  await symlinkFusePath(fs, "/filled", "/search");
  const found = await session.exec("cd job");
  assert.equal(found.exitCode, 0);
  assert.equal(found.stderr, "");
  assert.equal(found.stdout, "/search/job\n");
  assert.equal(found.state?.variables?.PWD, "/search/job");
});

test("physical cwd fallback rechecks absolute CDPATH during opaque execution", async t => {
  const fs = createMemoryFuseFileSystem();
  for (const path of ["/real", "/absolute"]) await mkdirFusePath(fs, path);
  await symlinkFusePath(fs, "/real", "/link");
  const real = await resolveFusePath(fs, "/real");
  t.after(() => real.forget());
  let changed = false;
  const shell = new Shell({ fs: {
    ...fs,
    lookup: async (...args) => {
      try { return await fs.lookup(...args); }
      catch (error) {
        if (!changed && args[0] === real.ino && new TextDecoder().decode(args[1]) === "job") {
          changed = true;
          await mkdirFusePath(fs, "/absolute/job");
        }
        throw error;
      }
    },
  } });
  shell.use((_command, next) => next());
  t.after(() => shell.dispose());
  const result = await shell.createSession().exec("cd /link; CDPATH=/absolute; cd job");
  assert.equal(changed, true);
  assert.equal(result.exitCode, 0);
  assert.equal(result.stderr, "");
  assert.equal(result.stdout, "/absolute/job\n");
  assert.equal(result.state?.variables?.PWD, "/absolute/job");
});
