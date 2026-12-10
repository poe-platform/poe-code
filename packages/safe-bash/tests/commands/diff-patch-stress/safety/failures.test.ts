import { linkFusePath, readFuseDirectory, removeFusePath, renameFusePath, statFusePath, symlinkFusePath, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import assert from "node:assert/strict";
import test from "node:test";
import { FsError } from "../../../../src/contracts/index.js";
import { assertBytes, bytes, creation, cwd, deletion, instrument, invoke, memory, replacement, snapshot } from "./helpers.js";

for (const method of ["lookup", "open", "read"] as const) {
  for (const code of ["EACCES", "EIO", "EPERM"] as const) {
    test(`atomic extension ${method} ${code} on later target stops prevalidation without writes`, async () => {
      const backing = await memory({ first: "old\n", second: "old\n", third: "old\n" });
      const before = await snapshot(backing);
      const controller = new AbortController();
      let injected = false;
      const observed = instrument(backing, {
        before(operation) {
          assert.equal(operation.signal?.aborted, ["release", "forget", "releasedir"].includes(operation.method) ? undefined : false);
          if (operation.method === method && operation.path === `${cwd}/second`) {
            injected = true;
            throw new FsError(code, { syscall: method, path: operation.path });
          }
        },
      });
      const result = await invoke(observed.fs, "patch", { args: ["--atomic"], input: replacement("first") + replacement("second") + replacement("third"), signal: controller.signal });
      assert(injected);
      assert.equal(result.exitCode, 2, result.stderr);
      assert.match(result.stderr, new RegExp(code));
      assert.equal(result.stdout, "");
      assert.deepEqual(observed.mutations(), []);
      assert.deepEqual(await snapshot(backing), before);
    });
  }
}

for (const failedIndex of [0, 1, 2]) {
  for (const operation of ["publish", "unlink"] as const) {
    test(`atomic extension ${operation} failure at commit ${failedIndex + 1} preserves precisely the completed prefix`, async () => {
      const names = ["first", "second", "third"];
      const backing = await memory(Object.fromEntries(names.map(name => [name, "old\n"])));
      const identities = await Promise.all(names.map(name => statFusePath(backing, `${cwd}/${name}`, {followFinal:false})));
      const observed = instrument(backing, {
        before(call) {
          if (call.method === operation && call.path === `${cwd}/${names[failedIndex]!}`) throw new FsError("EROFS", { path: call.path });
          if (call.method === "rename") throw new Error("unexpected atomic-publish attempt");
        },
      });
      const input = names.map(name => operation === "unlink" ? deletion(name) : replacement(name)).join("");
      const result = await invoke(observed.fs, "patch", { args: ["--atomic"], input });
      assert.equal(result.exitCode, 2, result.stderr);
      assert.match(result.stderr, new RegExp(`${failedIndex}/3 files committed`));
      assert.match(result.stderr, /failing operation may have side effects/u);
      assert.equal(result.stdout, "");
      assert.deepEqual(observed.mutations().map(call => [call.method, call.path]), names.slice(0, failedIndex + 1).map(name => [operation, `${cwd}/${name}`]));
      for (const [index, name] of names.entries()) {
        if (operation === "unlink" && index < failedIndex) await assert.rejects(statFusePath(backing, `${cwd}/${name}`, {followFinal:false}), { code: "ENOENT" });
        else {
          await assertBytes(backing, name, index < failedIndex ? "new\n" : "old\n");
          const inode = (await statFusePath(backing, `${cwd}/${name}`, {followFinal:false})).ino;
          if (index < failedIndex) assert.notEqual(inode, identities[index]!.ino, "completed publication installs its staged inode");
          else assert.equal(inode, identities[index]!.ino, "failed and unattempted targets retain their original inodes");
        }
      }
      assert.deepEqual((await readFuseDirectory(backing, cwd)).map(entry => Buffer.from(entry.name).toString()).sort(), operation === "unlink" ? names.slice(failedIndex) : names);
    });
  }
}

for (const operation of ["publish", "unlink"] as const) {
  test(`atomic extension: a ${operation} that mutates then throws is not falsely rolled back or counted successful`, async () => {
    const backing = await memory({ first: "old\n", second: "old\n", third: "old\n" });
    const observed = instrument(backing, {
      async before(call) {
        if (call.method !== operation || call.path !== `${cwd}/second`) return;
        if (operation === "publish") await writeFuseFile(backing, call.path, bytes("partially accepted host bytes"));
        else await removeFusePath(backing, call.path);
        throw new FsError("EIO", { path: call.path });
      },
    });
    const input = replacement("first") + (operation === "publish" ? replacement("second") : deletion("second")) + replacement("third");
    const result = await invoke(observed.fs, "patch", { input });
    assert.equal(result.exitCode, 2, result.stderr);
    assert.match(result.stderr, /1\/3 files committed; failing operation may have side effects/u);
    await assertBytes(backing, "first", "new\n");
    if (operation === "publish") await assertBytes(backing, "second", "partially accepted host bytes");
    else await assert.rejects(statFusePath(backing, `${cwd}/second`, {followFinal:false}), { code: "ENOENT" });
    await assertBytes(backing, "third", "old\n");
    assert.deepEqual(observed.mutations().map(call => call.path), [`${cwd}/first`, `${cwd}/second`]);
    assert.deepEqual((await readFuseDirectory(backing, cwd)).map(entry => Buffer.from(entry.name).toString()).sort(), operation === "unlink" ? ["first", "third"] : ["first", "second", "third"]);
  });
}

for (const operation of ["publish", "unlink"] as const) {
  test(`a ${operation} whose acknowledgement fails is not falsely rolled back or counted successful`, async () => {
    const backing = await memory({ first: "old\n", second: "old\n", third: "old\n" });
    const observed = instrument(backing, {
      after(call) {
        if (call.method !== operation || call.path !== `${cwd}/second`) return;
        throw new FsError("EIO", { path: call.path });
      },
    });
    const input = replacement("first") + (operation === "publish" ? replacement("second") : deletion("second")) + replacement("third");
    const result = await invoke(observed.fs, "patch", { input });
    assert.equal(result.exitCode, 2, result.stderr);
    assert.match(result.stderr, /1\/3 files committed; failing operation may have side effects/u);
    await assertBytes(backing, "first", "new\n");
    if (operation === "publish") await assertBytes(backing, "second", "new\n");
    else await assert.rejects(statFusePath(backing, `${cwd}/second`, {followFinal:false}), { code: "ENOENT" });
    await assertBytes(backing, "third", "old\n");
    assert.deepEqual(observed.mutations().map(call => call.path), [`${cwd}/first`, `${cwd}/second`]);
    assert.deepEqual((await readFuseDirectory(backing, cwd)).map(entry => Buffer.from(entry.name).toString()).sort(), operation === "unlink" ? ["first", "third"] : ["first", "second", "third"]);
  });
}

test("exclusive creation refuses a competing new file without cleanup unlink", async () => {
  const backing = await memory({ first: "old\n", third: "old\n" });
  let competingIdentity: bigint | undefined;
  const observed = instrument(backing, {
    async before(call) {
      if (call.method === "publish" && call.path === `${cwd}/created`) {
        await writeFuseFile(backing, call.path, bytes("competitor\n"));
        competingIdentity = (await statFusePath(backing, call.path, {followFinal:false})).ino;
      }
    },
  });
  const fs = observed.fs;
  const publish = fs.publish!;
  fs.publish = (parent, name, source, options) => {
    if (new TextDecoder("utf-8", { ignoreBOM: true }).decode(name) === "created") assert.equal(options.expected, null, "new destinations require atomic absence checking");
    return publish(parent, name, source, options);
  };
  const result = await invoke(fs, "patch", { input: replacement("first") + creation("created") + replacement("third") });
  assert.equal(result.exitCode, 2, result.stderr);
  assert.match(result.stderr, /1\/3 files committed/u);
  assert.match(result.stderr, /EEXIST/u);
  await assertBytes(backing, "first", "new\n");
  await assertBytes(backing, "created", "competitor\n");
  await assertBytes(backing, "third", "old\n");
  assert.equal((await statFusePath(backing, `${cwd}/created`, {followFinal:false})).ino, competingIdentity);
  assert.deepEqual(observed.mutations().map(call => [call.method, call.path]), [["publish", `${cwd}/first`], ["publish", `${cwd}/created`]]);
  assert.deepEqual((await readFuseDirectory(backing, cwd)).map(entry => Buffer.from(entry.name).toString()).sort(), ["created", "first", "third"]);
});

for (const change of ["content", "symlink", "hardlink", "removed", "parent"] as const) {
  test(`atomic extension observable ${change} change after preparation prevents every command write`, async () => {
    const backing = await memory({ first: "old\n", "dir/second": "old\n", sentinel: "sentinel\n" });
    let injected = false;
    let changedState: unknown[] = [];
    const observed = instrument(backing, {
      async after(call) {
        if (injected || call.method !== "release" || call.path !== `${cwd}/dir/second`) return;
        injected = true;
        if (change === "content") await writeFuseFile(backing, `${cwd}/first`, bytes("concurrent\n"));
        if (change === "symlink") { await removeFusePath(backing, `${cwd}/first`); await symlinkFusePath(backing, "sentinel", `${cwd}/first`); }
        if (change === "hardlink") await linkFusePath(backing, `${cwd}/first`, `${cwd}/alias`);
        if (change === "removed") await removeFusePath(backing, `${cwd}/first`);
        if (change === "parent") { await renameFusePath(backing, `${cwd}/dir`, `${cwd}/moved`); await symlinkFusePath(backing, "moved", `${cwd}/dir`); }
        changedState = await snapshot(backing);
      },
    });
    const result = await invoke(observed.fs, "patch", { args: ["--atomic", "-p0"], input: replacement("first") + replacement("dir/second") });
    assert(injected);
    assert.notEqual(result.exitCode, 0, result.stderr);
    assert.equal(result.stdout, "");
    assert.deepEqual(observed.mutations(), []);
    assert.deepEqual(await snapshot(backing), changedState);
  });
}

test("rename capability and rename failures are not used as an atomicity fallback", async () => {
  const backing = await memory();
  const observed = instrument(backing, { before(call) { if (call.method === "rename") throw new FsError("EXDEV"); } });
  const fs = observed.fs;
  delete fs.rename;
  const result = await invoke(fs, "patch", { input: replacement() });
  assert.equal(result.exitCode, 0, result.stderr);
  await assertBytes(backing, "target", "new\n");
  assert.deepEqual(observed.mutations().map(call => call.method), ["publish"]);
});

test("atomic extension status sink failure after publication preserves all committed files", async () => {
  const backing = await memory({ first: "old\n", second: "old\n" });
  const observed = instrument(backing);
  const result = await invoke(observed.fs, "patch", {
    args: ["--atomic"], input: replacement("first") + replacement("second"),
    stdout: { async write() { throw new FsError("EPIPE"); } },
  });
  assert.equal(result.exitCode, 2, result.stderr);
  assert.match(result.stderr, /EPIPE/u);
  await assertBytes(backing, "first", "new\n");
  await assertBytes(backing, "second", "new\n");
  assert.deepEqual(observed.mutations().map(call => call.method), ["publish", "publish"]);
});

test("failed diagnostic sink rejects rather than reporting successful handling", async () => {
  const backing = await memory();
  const before = await snapshot(backing);
  const reason = new Error("diagnostic sink failure");
  await assert.rejects(invoke(backing, "patch", { input: "malformed\n", stderr: { async write() { throw reason; } } }), error => error === reason);
  assert.deepEqual(await snapshot(backing), before);
});

for (const phase of ["preflight", "publication"] as const) test(`same-byte replacement during ${phase} preserves the publication identity boundary`, async () => {
  const backing = await memory();
  const initial = (await statFusePath(backing, `${cwd}/target`, {followFinal:false})).ino;
  let replacementIdentity: bigint | undefined;
  let targetReads = 0;
  const replaceTarget = async (path: string) => {
    await removeFusePath(backing, path);
    await writeFuseFile(backing, path, bytes("old\n"));
    replacementIdentity = (await statFusePath(backing, path, {followFinal:false})).ino;
  };
  const observed = instrument(backing, {
    async before(call) {
      if (phase === "publication" && call.method === "publish" && call.path === `${cwd}/target`) await replaceTarget(call.path);
    },
    async after(call) {
      if (phase !== "preflight" || call.method !== "release" || call.path !== `${cwd}/target` || ++targetReads !== 1) return;
      await replaceTarget(call.path);
    },
  });
  const result = await invoke(observed.fs, "patch", { input: replacement() });
  assert.equal(result.exitCode, phase === "publication" ? 2 : 0, result.stderr);
  if (phase === "publication") assert.match(result.stderr, /EAGAIN/u);
  else assert.equal(result.stderr, "");
  assert.notEqual(replacementIdentity, undefined);
  assert.notEqual(replacementIdentity, initial);
  const finalIdentity = (await statFusePath(backing, `${cwd}/target`, {followFinal:false})).ino;
  if (phase === "publication") assert.equal(finalIdentity, replacementIdentity);
  else {
    assert.notEqual(finalIdentity, replacementIdentity);
    assert.notEqual(finalIdentity, initial);
  }
  await assertBytes(backing, "target", phase === "publication" ? "old\n" : "new\n");
  assert.deepEqual(observed.mutations().map(call => [call.method, call.path]), [["publish", `${cwd}/target`]]);
  assert.deepEqual((await readFuseDirectory(backing, cwd)).map(entry => Buffer.from(entry.name).toString()), ["target"]);
});

test("recursive diff later lstat failure preserves valid comparisons and continues", async () => {
  const backing = await memory({ "left/first": "old\n", "right/first": "new\n", "left/later/target": "old\n", "right/later/target": "new\n", "left/zafter": "before\n", "right/zafter": "after\n" });
  const before = await snapshot(backing);
  let injected = false;
  const observed = instrument(backing, {
    before(call) {
      if (call.method === "lookup" && call.path === `${cwd}/right/later/target`) {
        injected = true;
        throw new FsError("EACCES", { path: call.path });
      }
    },
  });
  const result = await invoke(observed.fs, "diff", { args: ["-r", "left", "right"] });
  assert(injected);
  assert.equal(result.exitCode, 2, result.stderr);
  assert.equal(result.stdout, "diff -r left/first right/first\n1c1\n< old\n---\n> new\ndiff -r left/zafter right/zafter\n1c1\n< before\n---\n> after\n");
  assert.match(result.stderr, /EACCES/u);
  assert.deepEqual(observed.mutations(), []);
  assert.deepEqual(await snapshot(backing), before);
});

for (const method of ["open", "read", "readdir"] as const) {
  test(`recursive diff later ${method} failure emits no buffered partial patch`, async () => {
    const backing = await memory({ "left/first": "old\n", "right/first": "new\n", "left/later/target": "old\n", "right/later/target": "new\n" });
    const before = await snapshot(backing);
    let injected = false;
    let failedReadClosed = false;
    const observed = instrument(backing, {
      before(call) {
        const target = method === "readdir" ? `${cwd}/right/later` : `${cwd}/right/later/target`;
        if (call.method === method && call.path === target) {
          injected = true;
          throw new FsError("EACCES", { path: call.path });
        }
      },
    });
    const fs = observed.fs;
    const release = fs.release;
    fs.release = async (...args) => { await release(...args); failedReadClosed = true; };
    const result = await invoke(fs, "diff", { args: ["-r", "left", "right"] });
    assert(injected);
    if (method === "read") assert.equal(failedReadClosed, true, "the retained input closes after its payload read fails");
    assert.equal(result.exitCode, 2, result.stderr);
    assert.equal(result.stdout, "");
    assert.match(result.stderr, /EACCES/u);
    assert.deepEqual(observed.mutations(), []);
    assert.deepEqual(await snapshot(backing), before);
  });
}

test("commit-stage lstat failure reports the existing prefix without attempting second write", async () => {
  const backing = await memory({ first: "old\n", second: "old\n", third: "old\n" });
  let published = false;
  const observed = instrument(backing, {
    before(call) { if (published && call.method === "lookup" && call.path === `${cwd}/second`) throw new FsError("EIO"); },
    after(call) { if (call.method === "publish") published = true; },
  });
  const result = await invoke(observed.fs, "patch", { input: replacement("first") + replacement("second") + replacement("third") });
  assert.equal(result.exitCode, 2, result.stderr);
  assert.match(result.stderr, /1\/3 files committed/u);
  await assertBytes(backing, "first", "new\n");
  await assertBytes(backing, "second", "old\n");
  await assertBytes(backing, "third", "old\n");
  assert.deepEqual(observed.mutations().map(call => call.path), [`${cwd}/first`]);
});
