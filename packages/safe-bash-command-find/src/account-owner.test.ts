import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { mkdirFusePath, readFuseFile, statFusePath, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { FsError, toByteSource, type CommandContext, type FuseFileSystem } from "safe-bash-contracts";
import { createFindCommand } from "./index.js";

async function run(fs: FuseFileSystem, args: string[], options: Partial<CommandContext> = {}) {
  let stdout = "", stderr = "";
  const result = await createFindCommand().execute({
    command: "find", args, cwd: "/", env: {}, fs, stdin: toByteSource(""),
    signal: new AbortController().signal,
    stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
    stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
    ...options,
  });
  return { ...result, stdout, stderr };
}

async function fixture(t: TestContext, passwd?: string, group?: string) {
  const fs = createMemoryFuseFileSystem();
  t.after(() => fs.destroy());
  await mkdirFusePath(fs, "/etc");
  if (passwd !== undefined) await writeFuseFile(fs, "/etc/passwd", Buffer.from(passwd));
  if (group !== undefined) await writeFuseFile(fs, "/etc/group", Buffer.from(group));
  for (const name of ["a", "b"]) await writeFuseFile(fs, `/${name}`, Buffer.from("keep"));
  const lookup = fs.lookup.bind(fs);
  t.mock.method(fs, "lookup", async (...args: Parameters<typeof lookup>) => {
    const entry = await lookup(...args);
    const name = new TextDecoder().decode(args[1]);
    return name === "a" || name === "b" ? { ...entry, attr: { ...entry.attr, uid: name === "a" ? 7 : 9, gid: name === "a" ? 8 : 10 } } : entry;
  });
  return fs;
}

// GNU findutils 4.9.0, Owner: resolve a name first, then accept a numeric ID.
for (const [predicate, name, id] of [["-user", "alice", "7"], ["-group", "staff", "8"]]) {
  test(`find ${predicate} resolves a one-row virtual database and numeric fallback`, async t => {
    const fs = await fixture(t, "alice:x:7:8::/:/bin/sh", "staff:x:8:");
    for (const operand of [name!, id!, `000${id}`]) {
      assert.deepEqual(await run(fs, ["/a", "/b", predicate!, operand]), { exitCode: 0, stdout: "/a\n", stderr: "" });
    }
  });
  test(`find ${predicate} prefers numeric account names over IDs`, async t => {
    const fs = await fixture(t, "7:x:9:10::/:/bin/sh\n", "8:x:10:\n");
    assert.deepEqual(await run(fs, ["/a", "/b", predicate!, id!]), { exitCode: 0, stdout: "/b\n", stderr: "" });
  });
  test(`find ${predicate} rejects unknown names before output, deletion, or file truncation`, async t => {
    const fs = await fixture(t);
    for (const operand of ["absent", "root", "", "7x", "9007199254740992"]) {
      const result = await run(fs, ["/a", "-print", "-delete", "-fprint", "/b", predicate!, operand]);
      assert.equal(result.exitCode, 2);
      assert.equal(result.stdout, "");
      assert.ok(result.stderr.includes(predicate!), result.stderr);
      assert.equal((await statFusePath(fs, "/a")).type, "file");
      assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/b")), "keep");
    }
  });
  test(`find ${predicate} accepts numeric IDs without account files`, async t => {
    const fs = await fixture(t);
    assert.deepEqual(await run(fs, ["/a", predicate!, id!]), { exitCode: 0, stdout: "/a\n", stderr: "" });
  });
}

test("find loads each virtual account database once per invocation", async t => {
  const fs = await fixture(t, "alice:x:7:8::/:/bin/sh\n", "staff:x:8:\n");
  const read = t.mock.method(fs, "read");
  const release = t.mock.method(fs, "release");
  let held = 0;
  assert.deepEqual(await run(fs, ["/a", "/b", "-user", "alice", "-group", "staff", "-user", "alice", "-group", "staff"], {
    memoryBudget: { reserve(bytes) { held += bytes; return () => { held -= bytes; }; } },
  }), { exitCode: 0, stdout: "/a\n", stderr: "" });
  assert.equal(read.mock.callCount(), 4);
  assert.equal(release.mock.callCount(), 2);
  assert.equal(held, 0);
});

for (const outcome of ["input", "memory", "work", "abort", "read"] as const) {
  test(`find account lookup releases readers and admission on ${outcome} failure`, async t => {
    const fs = await fixture(t, "alice:x:7:8::/:/bin/sh\n".repeat(100), "staff:x:8:\n");
    const reason = new Error("stop account lookup");
    const controller = new AbortController();
    const read = fs.read.bind(fs);
    let reading = false, held = 0;
    t.mock.method(fs, "read", async (...args: Parameters<typeof read>) => {
      reading = true;
      if (outcome === "abort") controller.abort(reason);
      if (outcome === "read") throw new FsError("EIO");
      return read(...args);
    });
    const release = t.mock.method(fs, "release");
    const result = run(fs, ["/a", "-user", "alice", "-delete"], {
      signal: controller.signal,
      ...(outcome === "input" ? { inputBudget: { maxBytes: 16, check(bytes: number) { if (bytes > 16) throw new FsError("EFBIG"); } } } : {}),
      checkBudget() { if (reading && outcome === "work") throw reason; },
      memoryBudget: { reserve(bytes) {
        if (reading && outcome === "memory") throw reason;
        held += bytes; return () => { held -= bytes; };
      } },
    });
    if (["memory", "work", "abort"].includes(outcome)) await assert.rejects(result, error => error === reason);
    else assert.equal((await result).exitCode, 1);
    assert.equal(release.mock.callCount(), 1);
    assert.equal(held, 0);
    assert.equal((await statFusePath(fs, "/a")).type, "file");
  });
}

test("find resolves aliases sharing an ID and zero IDs", async t => {
  const fs = await fixture(t, "first:x:7:8::/:/bin/sh\nalice:x:7:8::/:/bin/sh\nzero:x:0:0::/:/bin/sh\n", "first:x:8:\nstaff:x:8:\nzero:x:0:\n");
  assert.deepEqual(await run(fs, ["/a", "-user", "alice", "-group", "staff"]), { exitCode: 0, stdout: "/a\n", stderr: "" });
  for (const predicate of ["-user", "-group"]) {
    assert.deepEqual(await run(fs, ["/a", predicate, "zero"]), { exitCode: 0, stdout: "", stderr: "" });
  }
});

for (const [predicate, field] of [["-user", "uid"], ["-group", "gid"]] as const) {
  test(`find ${predicate} diagnoses missing metadata and keeps processing`, async t => {
    const fs = await fixture(t);
    const lookup = fs.lookup.bind(fs);
    t.mock.method(fs, "lookup", async (...args: Parameters<typeof lookup>) => {
      const entry = await lookup(...args);
      if (new TextDecoder().decode(args[1]) === "a") Reflect.deleteProperty(entry.attr, field);
      return entry;
    });
    const result = await run(fs, ["/a", "/b", predicate, field === "uid" ? "9" : "10"]);
    assert.equal(result.exitCode, 1);
    assert.equal(result.stdout, "/b\n");
    assert.ok(result.stderr.includes(`${field} unavailable`), result.stderr);
  });
  test(`find ${predicate} propagates unreadable database errors before actions`, async t => {
    const fs = await fixture(t, "alice:x:7:8::/:/bin/sh", "staff:x:8:");
    t.mock.method(fs, "read", async () => { throw new FsError("EACCES"); });
    const result = await run(fs, ["/a", "-delete", predicate, field === "uid" ? "7" : "8"]);
    assert.equal(result.exitCode, 1);
    assert.ok(result.stderr.includes("EACCES"), result.stderr);
    assert.equal((await statFusePath(fs, "/a")).type, "file");
  });
  test(`find ${predicate} rejects a missing operand before actions`, async t => {
    const fs = await fixture(t);
    const result = await run(fs, ["/a", "-delete", predicate]);
    assert.equal(result.exitCode, 2);
    assert.ok(result.stderr.includes("requires an argument"), result.stderr);
    assert.equal((await statFusePath(fs, "/a")).type, "file");
  });
}

test("find -group reads a group-only database without opening passwd", async t => {
  const fs = await fixture(t, undefined, "staff:x:8:");
  const lookup = fs.lookup.bind(fs);
  t.mock.method(fs, "lookup", async (...args: Parameters<typeof lookup>) => {
    assert.notEqual(new TextDecoder().decode(args[1]), "passwd");
    return lookup(...args);
  });
  assert.deepEqual(await run(fs, ["/a", "-group", "staff"]), { exitCode: 0, stdout: "/a\n", stderr: "" });
});

test("find decodes split account records once and releases admission on output failure", async t => {
  const fs = await fixture(t, "#".repeat(1022) + "\néloïse:x:7:8::/:/bin/sh\n", "staff:x:8:\n");
  let held = 0;
  const result = await run(fs, ["/a", "-user", "éloïse", "-group", "staff", "-print"], {
    memoryBudget: { reserve(bytes) { held += bytes; return () => { held -= bytes; }; } },
    stdout: { async write() { throw new FsError("EPIPE"); } },
  });
  assert.equal(result.exitCode, 141);
  assert.equal(held, 0);
});

test("find applies one input budget across user and group databases", async t => {
  const passwd = "alice:x:7:8::/:/bin/sh\n", group = "staff:x:8:\n";
  const fs = await fixture(t, passwd, group);
  const result = await run(fs, ["/a", "-user", "alice", "-group", "staff", "-delete"], {
    inputBudget: { maxBytes: passwd.length, check(bytes) { if (bytes > passwd.length) throw new FsError("EFBIG"); } },
  });
  assert.equal(result.exitCode, 1);
  assert.ok(result.stderr.includes("EFBIG"), result.stderr);
  assert.equal((await statFusePath(fs, "/a")).type, "file");
});
