import assert from "node:assert/strict";
import test from "node:test";
import { mkdirFusePath, readFuseFile, renameFusePath, statFusePath, symlinkFusePath, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { FsError } from "../../src/contracts/index.js";
import { standardCommands } from "../../src/commands/index.js";
import { Shell, ShellLimitError } from "../../src/shell/index.js";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { setup } from "./helpers.js";

for (const command of ["echo", "say"]) for (const depth of [1, 16]) test(`${command} appends resolve cwd once at depth ${depth}`, async t => {
  const cwd = "/d".repeat(depth);
  const { fs, shell } = setup({ cwd });
  t.after(() => shell.dispose());
  shell.use(standardCommands());
  await mkdirFusePath(fs, cwd, { recursive: true });
  await writeFuseFile(fs, `${cwd}/log`, new Uint8Array());
  const lookup = t.mock.method(fs, "lookup");
  const forget = t.mock.method(fs, "forget");
  const open = t.mock.method(fs, "open");
  const append = fs.append!;
  let appends = 0;
  fs.append = (...args) => { appends++; return append(...args); };
  const release = t.mock.method(fs, "release");
  const result = await shell.exec(`for i in {1..100}; do ${command} ok >>log; done`);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stdout, "");
  assert.equal(result.stderr, "");
  assert.equal(open.mock.callCount(), 100);
  assert.equal(appends, 100);
  assert.equal(release.mock.callCount(), 100);
  assert.equal(forget.mock.callCount(), lookup.mock.callCount());
  assert.equal(lookup.mock.callCount(), depth + 100);
  assert.equal(new TextDecoder().decode(await readFuseFile(fs, `${cwd}/log`)), "ok\n".repeat(100));
});

test("each append observes file replacement while cwd retains its identity across rename and cd", async t => {
  const { fs, shell } = setup({ cwd: "/work" });
  t.after(() => shell.dispose());
  await mkdirFusePath(fs, "/work/child", { recursive: true });
  await mkdirFusePath(fs, "/replacement");
  shell.register({ name: "replace", async execute() {
    await renameFusePath(fs, "/work/log", "/work/old");
    await writeFuseFile(fs, "/work/log", new TextEncoder().encode("new\n"));
    await renameFusePath(fs, "/work", "/moved");
    await renameFusePath(fs, "/replacement", "/work");
    return { exitCode: 0 };
  } });
  const result = await shell.exec("say first >>log; replace; say second >>log; cd child; say child >>log");
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stderr, "");
  for (const [path, text] of [["/moved/old", "first\n"], ["/moved/log", "new\nsecond\n"], ["/moved/child/log", "child\n"]]) {
    assert.equal(new TextDecoder().decode(await readFuseFile(fs, path!)), text);
  }
  await assert.rejects(statFusePath(fs, "/work/log"), { code: "ENOENT" });
});

test("relative append creation preserves umask, combined output and descriptor identity", async t => {
  const { fs, shell } = setup({ cwd: "/work" });
  t.after(() => shell.dispose());
  await mkdirFusePath(fs, "/work");
  const result = await shell.exec("umask 077; both &>>log; umask 027; say next >>other; exec 3>>log; [[ /dev/fd/3 -ef log ]] || exit 99; exec 3>&-");
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stdout, "");
  assert.equal(result.stderr, "");
  assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/work/log")), "out\nerr\n");
  assert.equal((await statFusePath(fs, "/work/log")).mode! & 0o777, 0o600);
  assert.equal((await statFusePath(fs, "/work/other")).mode! & 0o777, 0o640);
});

test("relative append symlinks retain the full namespace, dangling creation and loop errors", async t => {
  const { fs, shell } = setup({ cwd: "/work" });
  t.after(() => shell.dispose());
  await mkdirFusePath(fs, "/work");
  await writeFuseFile(fs, "/outside", new Uint8Array());
  for (const [name, target] of [["absolute", "/outside"], ["relative", "../outside"], ["dangling", "../created"], ["loop", "loop"]]) {
    await symlinkFusePath(fs, target!, `/work/${name}`);
  }
  const result = await shell.exec("say a >>absolute; say b >>relative; say c >>dangling; say bad >>loop");
  assert.equal(result.exitCode, 1);
  assert.match(result.stderr, /loop: Too many levels of symbolic links/);
  assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/outside")), "a\nb\n");
  assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/created")), "c\n");
});

test("relative append symlinks keep full-path follow authorization", async t => {
  const fs = createMemoryFuseFileSystem();
  await mkdirFusePath(fs, "/work");
  await writeFuseFile(fs, "/outside", new Uint8Array());
  await symlinkFusePath(fs, "/outside", "/work/link");
  const confirmed: string[] = [];
  const { shell } = setup({ cwd: "/work", fs: { ...fs, async confirmFollow(proof) {
    assert.equal(proof.root, fs.root);
    assert.equal(proof.confined, false);
    confirmed.push(new TextDecoder().decode(proof.operand));
    throw new FsError("EACCES");
  } } });
  t.after(() => shell.dispose());
  const result = await shell.exec("say denied >>link");
  assert.equal(result.exitCode, 1);
  assert.match(result.stderr, /Permission denied/);
  assert.deepEqual(confirmed, ["/work/link"]);
  assert.equal((await readFuseFile(fs, "/outside")).length, 0);
});

test("append falls back for unretained cwd and non-leaf paths", async t => {
  const fs = createMemoryFuseFileSystem();
  await mkdirFusePath(fs, "/work");
  const { getpath: ignoredGetpath, ...untracked } = fs;
  const { shell } = setup({ cwd: "/work", fs: untracked });
  t.after(() => shell.dispose());
  const result = await shell.exec("say a >>log; say b >>./log; say c >>/work/log; say d >>../work/log");
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stderr, "");
  assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/work/log")), "a\nb\nc\nd\n");
});

for (const pathLimits of [{ maxPathBytes: 10 }, { maxPathComponents: 1 }]) {
  test(`relative appends preserve full pathname limits ${JSON.stringify(pathLimits)}`, async t => {
    const fs = createMemoryFuseFileSystem();
    await mkdirFusePath(fs, "/work");
    const shell = new Shell({ cwd: "/work", fs: { ...fs, pathLimits } });
    t.after(() => shell.dispose());
    const result = await shell.exec(": >>long-file");
    assert.equal(result.exitCode, 1);
    assert.match(result.stderr, /ENAMETOOLONG/);
    await assert.rejects(statFusePath(fs, "/work/long-file"), { code: "ENOENT" });
  });
}

for (const failure of ["cancel", "budget"]) test(`relative appends retire references and handles on ${failure}`, async t => {
  const { fs, shell } = setup({ cwd: "/work", ...(failure === "budget" ? { limits: { maxOutputBytes: 2 } } : {}) });
  t.after(() => shell.dispose());
  await mkdirFusePath(fs, "/work");
  await writeFuseFile(fs, "/work/log", new Uint8Array());
  const controller = new AbortController();
  const reason = new Error("cancel append");
  const { lookup, forget, append } = fs;
  let retained = 0;
  t.mock.method(fs, "lookup", async (...args: Parameters<typeof lookup>) => {
    const entry = await lookup(...args);
    retained++;
    return entry;
  });
  t.mock.method(fs, "forget", async (...args: Parameters<typeof forget>) => {
    retained -= args[1];
    return forget(...args);
  });
  fs.append = async (...args) => {
    const result = await append!(...args);
    if (failure === "cancel") controller.abort(reason);
    return result;
  };
  const open = t.mock.method(fs, "open");
  const release = t.mock.method(fs, "release");
  await assert.rejects(shell.exec("for i in 1 2 3; do say ok >>log; done", { signal: controller.signal }),
    error => failure === "cancel" ? error === reason : error instanceof ShellLimitError && error.limit === "maxOutputBytes");
  assert.equal(retained, 0);
  assert.equal(open.mock.callCount(), release.mock.callCount());
});
