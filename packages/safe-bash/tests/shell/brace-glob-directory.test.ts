import { FsError, mkdirFusePath, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import assert from "node:assert/strict";
import test from "node:test";
import { setup } from "./helpers.js";

test("brace glob alternatives enumerate their shared directory once", async context => {
  const cwd = "/a/b/c/d";
  const { fs, shell } = setup({ cwd, env: { LC_ALL: "C" } });
  context.after(() => shell.dispose());
  await mkdirFusePath(fs, cwd, { recursive: true });
  const names = Array.from({ length: 100 }, (_, index) => `f${index}`);
  for (const name of names) await writeFuseFile(fs, `${cwd}/${name}`, new Uint8Array());
  const opens = context.mock.method(fs, "opendir");
  const reads = context.mock.method(fs, "readdir");
  const closes = context.mock.method(fs, "releasedir");
  const result = await shell.exec("args f{0..99}*");
  assert.equal(result.exitCode, 0);
  assert.equal(result.stderr, "");
  assert.deepEqual(JSON.parse(result.stdout), names.flatMap(prefix => names.filter(name => name.startsWith(prefix)).sort()));
  assert.equal(opens.mock.callCount(), 1);
  assert.equal(reads.mock.callCount(), 1);
  assert.equal(closes.mock.callCount(), 1);
});

test("brace glob listings expire between words, commands and executions", async context => {
  const { fs, shell } = setup();
  context.after(() => shell.dispose());
  await writeFuseFile(fs, "/f0", new Uint8Array());
  const result = await shell.exec("args f{0,1}* $(>f1) f{0,1}*; >f2; args f{0,2}*");
  assert.equal(result.exitCode, 0);
  assert.equal(result.stderr, "");
  assert.equal(result.stdout, '["f0","f1*","f0","f1"]["f0","f2"]');
  await writeFuseFile(fs, "/f3", new Uint8Array());
  const later = await shell.exec("args f{0,3}*");
  assert.equal(later.exitCode, 0);
  assert.equal(later.stderr, "");
  assert.equal(later.stdout, '["f0","f3"]');
});

for (const source of [
  'args f{0,$(>f1; say 1)}*',
  'args f{0,${missing:-$(>f1; say 1)}}*',
]) {
  test(`brace glob substitutions see directory mutations: ${source}`, async context => {
    const { fs, shell } = setup();
    context.after(() => shell.dispose());
    await writeFuseFile(fs, "/f0", new Uint8Array());
    const result = await shell.exec(source);
    assert.equal(result.exitCode, 0);
    assert.equal(result.stderr, "");
    assert.equal(result.stdout, '["f0","f1"]');
  });
}

for (const code of ["EACCES", "EIO"] as const) {
  test(`brace glob read failures retain ${code} behavior and close handles`, async context => {
    const { fs, shell } = setup();
    context.after(() => shell.dispose());
    await writeFuseFile(fs, "/f0", new Uint8Array());
    const closes = context.mock.method(fs, "releasedir");
    const read = fs.readdir.bind(fs);
    let fail = true;
    context.mock.method(fs, "readdir", (...args: Parameters<typeof fs.readdir>) => {
      if (fail) { fail = false; throw new FsError(code); }
      return read(...args);
    });
    if (code === "EACCES") {
      const result = await shell.exec("args f{0,0}*");
      assert.equal(result.exitCode, 0);
      assert.equal(result.stderr, "");
      assert.equal(result.stdout, '["f0*","f0"]');
      assert.equal(closes.mock.callCount(), 2);
    } else {
      const result = await shell.exec("args f{0,0}*");
      assert.equal(result.exitCode, 1);
      assert.equal(result.stdout, "");
      assert.ok(result.stderr.includes("EIO"), result.stderr);
      assert.equal(closes.mock.callCount(), 1);
    }
    assert.equal((await shell.exec("args f{0,0}*")).stdout, '["f0","f0"]');
  });
}


test("brace glob listing retention is bounded across directories", async context => {
  const { fs, shell } = setup({ env: { LC_ALL: "C" } });
  context.after(() => shell.dispose());
  const names = Array.from({ length: 100 }, (_, index) => `f${index}-${"x".repeat(180)}`);
  for (const directory of ["a", "b"]) {
    await mkdirFusePath(fs, `/${directory}`);
    for (const name of names) await writeFuseFile(fs, `/${directory}/${name}`, new Uint8Array());
  }
  const opens = context.mock.method(fs, "opendir");
  const closes = context.mock.method(fs, "releasedir");
  const result = await shell.exec("args {a,b}/f{0,1}*");
  assert.equal(result.exitCode, 0);
  assert.equal(result.stderr, "");
  assert.deepEqual(JSON.parse(result.stdout), ["a", "b"].flatMap(directory => ["f0", "f1"].flatMap(prefix => names.filter(name => name.startsWith(prefix)).sort().map(name => `${directory}/${name}`))));
  // The second listing stays live for its alternatives without entering the full cache.
  assert.equal(opens.mock.callCount(), 2);
  assert.equal(closes.mock.callCount(), 2);
});

test("brace glob cancellation preserves its reason and closes directory handles", async context => {
  const { fs, shell } = setup();
  context.after(() => shell.dispose());
  const controller = new AbortController();
  const reason = Object.freeze({ cancelled: "brace glob read" });
  const read = fs.readdir.bind(fs);
  const closes = context.mock.method(fs, "releasedir");
  context.mock.method(fs, "readdir", async (...args: Parameters<typeof fs.readdir>) => {
    const entries = await read(...args);
    controller.abort(reason);
    return entries;
  });
  await assert.rejects(shell.exec("args f{0,1}*", { signal: controller.signal }), error => error === reason);
  assert.equal(closes.mock.callCount(), 1);
});

for (const option of ["nullglob", "failglob"]) {
  test(`brace glob listings preserve ${option} and are discarded after failure`, async context => {
    const { fs, shell } = setup();
    context.after(() => shell.dispose());
    await writeFuseFile(fs, "/f0", new Uint8Array());
    const result = await shell.exec(`shopt -s ${option}; args f{0,1}*`);
    assert.equal(result.exitCode, option === "failglob" ? 1 : 0);
    assert.equal(result.stdout, option === "failglob" ? "" : '["f0"]');
    if (option === "failglob") assert.ok(result.stderr.includes("no match: f1*"), result.stderr);
    else assert.equal(result.stderr, "");
    await writeFuseFile(fs, "/f1", new Uint8Array());
    const later = await shell.exec("args f{0,1}*");
    assert.equal(later.exitCode, 0);
    assert.equal(later.stderr, "");
    assert.equal(later.stdout, '["f0","f1"]');
  });
}

for (const count of [798, 799]) {
  test(`brace glob scans once at ${count} entries around the listing cache limit`, async context => {
    const { fs, shell } = setup();
    context.after(() => shell.dispose());
    await mkdirFusePath(fs, "/d");
    for (let index = 1; index <= count; index++) {
      await writeFuseFile(fs, `/d/file${String(index).padStart(5, "0")}`, new Uint8Array());
    }
    const opens = context.mock.method(fs, "opendir");
    const reads = context.mock.method(fs, "readdir");
    const closes = context.mock.method(fs, "releasedir");
    const suffixes = Array.from({ length: 32 }, (_, index) => `ext${index}`).join(",");
    const result = await shell.exec(`shopt -s nullglob; args /d/*.{${suffixes}}`);
    assert.equal(result.exitCode, 0);
    assert.equal(result.stderr, "");
    assert.equal(result.stdout, "[]");
    assert.equal(opens.mock.callCount(), 1);
    assert.equal(reads.mock.callCount(), 3);
    assert.equal(closes.mock.callCount(), 1);
  });
}

for (const option of ["", "nullglob", "failglob"]) {
  test(`oversized brace listings preserve sorting, duplicates and unmatched ${option || "literals"}`, async context => {
    const { fs, shell } = setup({ env: { LC_ALL: "C" } });
    context.after(() => shell.dispose());
    await mkdirFusePath(fs, "/d");
    for (let index = 0; index < 799; index++) {
      await writeFuseFile(fs, `/d/file${String(index).padStart(5, "0")}`, new Uint8Array());
    }
    for (const name of ["z.b", "b.a", "a.a", ".hidden.a"]) {
      await writeFuseFile(fs, `/d/${name}`, new Uint8Array());
    }
    const opens = context.mock.method(fs, "opendir");
    const closes = context.mock.method(fs, "releasedir");
    const result = await shell.exec(`${option ? `shopt -s ${option}; ` : ""}args /d/*.{b,a,a,missing}`);
    assert.equal(result.exitCode, option === "failglob" ? 1 : 0);
    if (option === "failglob") {
      assert.equal(result.stdout, "");
      assert.ok(result.stderr.includes("no match: /d/*.missing"), result.stderr);
    } else {
      assert.equal(result.stderr, "");
      assert.deepEqual(JSON.parse(result.stdout), ["/d/z.b", "/d/a.a", "/d/b.a", "/d/a.a", "/d/b.a", ...(option ? [] : ["/d/*.missing"])]);
    }
    assert.equal(opens.mock.callCount(), 1);
    assert.equal(closes.mock.callCount(), 1);
  });
}

test("oversized brace listings retire before directory changes, substitutions and command invocation", async context => {
  const { fs, shell, commands } = setup();
  context.after(() => shell.dispose());
  for (const directory of ["a", "b"]) {
    await mkdirFusePath(fs, `/${directory}`);
    for (let index = 0; index < 799; index++) {
      await writeFuseFile(fs, `/${directory}/file${String(index).padStart(5, "0")}`, new Uint8Array());
    }
  }
  let calls = 0;
  commands.register({ name: "available", execute(command) {
    const release = command.memoryBudget!.reserve(128 * 1024);
    release();
    calls++;
    return { exitCode: 0 };
  } });
  const opens = context.mock.method(fs, "opendir");
  // Only one oversized listing may remain live, including when returning to a directory.
  const source = "shopt -s nullglob; available /{a,b,a}/*.{x,y}";
  await assert.rejects(shell.exec(source, { limits: { maxMemoryBytes: 0 } }), { limit: "maxMemoryBytes" });
  opens.mock.resetCalls();
  const result = await shell.exec(source, { limits: { maxMemoryBytes: 128 * 1024 } });
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stderr, "");
  assert.equal(calls, 1);
  assert.equal(opens.mock.callCount(), 3);
  const mutation = await shell.exec("args /a/*.{x,$(>/a/new.y; say y)}");
  assert.equal(mutation.exitCode, 0, mutation.stderr);
  assert.equal(mutation.stderr, "");
  assert.equal(mutation.stdout, '["/a/*.x","/a/new.y"]');
});
