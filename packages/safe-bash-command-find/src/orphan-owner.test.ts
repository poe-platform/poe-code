import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { mkdirFusePath, statFusePath, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { FsError, toByteSource, type CommandContext, type FuseFileSystem } from "safe-bash-contracts";
import { createFindCommand } from "./index.js";

async function run(fs: FuseFileSystem, args: string[], options: Partial<CommandContext> = {}) {
  let stdout = "", stderr = "";
  const result = await createFindCommand().execute({
    command: "find", args, cwd: "/", env: {}, fs,
    signal: new AbortController().signal, stdin: toByteSource(""),
    stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
    stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
    ...options,
  });
  return { ...result, stdout, stderr };
}

for (const [predicate, field, database, record, id] of [
  ["-nouser", "uid", "passwd", "alice:x:7:8::/:/bin/sh\n", 7],
  ["-nogroup", "gid", "group", "staff:x:8:\n", 8],
] as const) {
  test(`find ${predicate} uses only virtual records and reads its database once`, async t => {
    const fs = createMemoryFuseFileSystem();
    Reflect.deleteProperty(fs, "openSnapshot");
    await mkdirFusePath(fs, "/etc");
    await writeFuseFile(fs, `/etc/${database}`, new TextEncoder().encode(record));
    for (const name of ["known", "orphan", "root"]) await writeFuseFile(fs, `/${name}`, new Uint8Array());
    const lookup = fs.lookup.bind(fs);
    t.mock.method(fs, "lookup", async (...args: Parameters<typeof lookup>) => {
      const entry = await lookup(...args);
      const name = new TextDecoder().decode(args[1]);
      return { ...entry, attr: { ...entry.attr, [field]: name === "known" ? id : name === "root" ? 0 : id + 2 } };
    });
    const open = t.mock.method(fs, "open");
    const release = t.mock.method(fs, "release");
    let held = 0;
    assert.deepEqual(await run(fs, ["/known", "/orphan", "/root", predicate, predicate], {
      memoryBudget: { reserve(bytes) { held += bytes; return () => { held -= bytes; }; } },
    }), { exitCode: 0, stdout: "/orphan\n/root\n", stderr: "" });
    assert.equal(open.mock.callCount(), 1, "one database open across predicates and entries");
    assert.equal(release.mock.callCount(), 1);
    assert.equal(held, 0);
  });

  for (const missing of ["ENOENT", "ENOTDIR"] as const) {
    test(`find ${predicate} treats ${missing} account files as empty databases`, async () => {
      const fs = createMemoryFuseFileSystem();
      Reflect.deleteProperty(fs, "openSnapshot");
      if (missing === "ENOTDIR") await writeFuseFile(fs, "/etc", new Uint8Array());
      await writeFuseFile(fs, "/orphan", new Uint8Array());
      assert.deepEqual(await run(fs, ["/orphan", predicate]), { exitCode: 0, stdout: "/orphan\n", stderr: "" });
    });
  }

  test(`find ${predicate} diagnoses unknown metadata and continues`, async t => {
    const fs = createMemoryFuseFileSystem();
    Reflect.deleteProperty(fs, "openSnapshot");
    for (const name of ["unknown", "orphan"]) await writeFuseFile(fs, `/${name}`, new Uint8Array());
    const lookup = fs.lookup.bind(fs);
    t.mock.method(fs, "lookup", async (...args: Parameters<typeof lookup>) => {
      const entry = await lookup(...args);
      const attr = { ...entry.attr };
      if (new TextDecoder().decode(args[1]) === "unknown") Reflect.deleteProperty(attr, field);
      return { ...entry, attr };
    });
    const result = await run(fs, ["/unknown", "/orphan", predicate]);
    assert.equal(result.exitCode, 1);
    assert.equal(result.stdout, "/orphan\n");
    assert.ok(result.stderr.includes(`${field} unavailable`), result.stderr);
  });

  test(`find ${predicate} rejects unreadable databases before actions`, async t => {
    const fs = createMemoryFuseFileSystem();
    Reflect.deleteProperty(fs, "openSnapshot");
    await mkdirFusePath(fs, "/etc");
    await writeFuseFile(fs, `/etc/${database}`, new TextEncoder().encode(record));
    await writeFuseFile(fs, "/keep", new Uint8Array());
    t.mock.method(fs, "open", async () => { throw new FsError("EACCES"); });
    let held = 0;
    const result = await run(fs, ["/keep", "-print", "-delete", predicate], {
      memoryBudget: { reserve(bytes) { held += bytes; return () => { held -= bytes; }; } },
    });
    assert.notEqual(result.exitCode, 0);
    assert.equal(result.stdout, "");
    assert.ok(result.stderr.includes("EACCES") || result.stderr.includes("denied"), result.stderr);
    assert.equal((await statFusePath(fs, "/keep")).type, "file");
    assert.equal(held, 0);
  });

  for (const failure of ["input", "memory", "work", "abort"] as const) {
    test(`find ${predicate} cleans up account readers after ${failure} denial`, async t => {
      const fs = createMemoryFuseFileSystem();
      Reflect.deleteProperty(fs, "openSnapshot");
      await mkdirFusePath(fs, "/etc");
      await writeFuseFile(fs, `/etc/${database}`, new TextEncoder().encode(record));
      await writeFuseFile(fs, "/keep", new Uint8Array());
      const reason = new Error("account lookup denied");
      const abort = new AbortController();
      let reading = false, held = 0;
      const read = fs.read.bind(fs);
      t.mock.method(fs, "read", async (...args: Parameters<typeof read>) => {
        reading = true;
        if (failure === "abort") abort.abort(reason);
        return read(...args);
      });
      const open = t.mock.method(fs, "open");
      const release = t.mock.method(fs, "release");
      const result = run(fs, ["/keep", "-delete", predicate], {
        signal: abort.signal,
        ...(failure === "input" ? { inputBudget: { maxBytes: 4, check(bytes: number) { if (bytes > 4) throw new FsError("EFBIG"); } } } : {}),
        checkBudget() { if (reading && failure === "work") throw reason; },
        memoryBudget: { reserve(bytes) {
          if (reading && failure === "memory") throw reason;
          held += bytes;
          return () => { held -= bytes; };
        } },
      });
      if (failure === "input") {
        const failed = await result;
        assert.equal(failed.exitCode, 1);
        assert.equal(failed.stdout, "");
      } else await assert.rejects(result, error => error === reason);
      assert.equal(held, 0);
      assert.equal(open.mock.callCount(), 1);
      assert.equal(release.mock.callCount(), 1);
      assert.equal((await statFusePath(fs, "/keep")).type, "file");
    });
  }
}

test("orphan predicates share reads with named predicates and retain duplicate-name IDs", async t => {
  const fs = createMemoryFuseFileSystem();
  Reflect.deleteProperty(fs, "openSnapshot");
  await mkdirFusePath(fs, "/etc");
  await writeFuseFile(fs, "/etc/passwd", new TextEncoder().encode("alice:x:7:8::/:/bin/sh\nalice:x:9:10::/:/bin/sh\n"));
  await writeFuseFile(fs, "/etc/group", new TextEncoder().encode("staff:x:8:\nstaff:x:10:\n"));
  for (const name of ["known", "duplicate", "orphan"]) await writeFuseFile(fs, `/${name}`, new Uint8Array());
  const lookup = fs.lookup.bind(fs);
  t.mock.method(fs, "lookup", async (...args: Parameters<typeof lookup>) => {
    const entry = await lookup(...args);
    const name = new TextDecoder().decode(args[1]);
    const uid = name === "known" ? 7 : name === "duplicate" ? 9 : 11;
    return { ...entry, attr: { ...entry.attr, uid, gid: uid + 1 } };
  });
  const open = t.mock.method(fs, "open");
  assert.deepEqual(await run(fs, ["/known", "/duplicate", "/orphan", "(", "-user", "alice", "-group", "staff", ")", "-o", "(", "-nouser", "-nogroup", ")"]),
    { exitCode: 0, stdout: "/known\n/orphan\n", stderr: "" });
  assert.equal(open.mock.callCount(), 2);
});
