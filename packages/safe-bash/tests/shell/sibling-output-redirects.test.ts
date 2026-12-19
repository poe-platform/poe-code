import assert from "node:assert/strict";
import test from "node:test";
import { mkdirFusePath, readFuseFile, renameFusePath, statFusePath, symlinkFusePath } from "@poe-code/safe-fs/runtime-core";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { setup } from "./helpers.js";

for (const depth of [1, 32]) for (const count of [1, 50, 200]) test(`${count} distinct output descriptors share an absolute parent at depth ${depth}`, async t => {
  const { fs, shell } = setup();
  t.after(() => shell.dispose());
  const parent = "/d".repeat(depth);
  await mkdirFusePath(fs, parent, { recursive: true });
  let lookups = 0;
  let references = 0;
  let handles = 0;
  let peak = 0;
  let atWrite = 0;
  const { lookup, forget, create, release, write } = fs;
  fs.lookup = async (...args) => { lookups++; const entry = await lookup(...args); references++; return entry; };
  fs.forget = async (ino, count) => { references -= count; await forget(ino, count); };
  fs.create = async (...args) => { const entry = await create!(...args); references++; peak = Math.max(peak, ++handles); return entry; };
  fs.release = async (...args) => { await release(...args); handles--; };
  fs.write = async (...args) => { atWrite = handles; return write!(...args); };
  const paths = Array.from({ length: count }, (_, i) => `${parent}/log${i}`);
  const result = await shell.exec(`umask 027; say done${paths.map((path, i) => ` ${i + 3}>${path}`).join("")} 1>&${count + 2}`);
  assert.deepEqual([result.exitCode, result.stdout, result.stderr], [0, "", ""]);
  assert.deepEqual([peak, atWrite, handles, references], [count, count, 0, 0]);
  assert.equal(lookups, depth + count);
  for (const [i, path] of paths.entries()) {
    assert.equal(new TextDecoder().decode(await readFuseFile(fs, path)), i === count - 1 ? "done\n" : "");
    assert.equal((await statFusePath(fs, path)).mode! & 0o777, 0o640);
  }
});

test("redirect expansion replaces a previously resolved parent before the next sibling opens", async t => {
  const { fs, shell } = setup();
  t.after(() => shell.dispose());
  await mkdirFusePath(fs, "/work");
  await mkdirFusePath(fs, "/replacement");
  shell.register({ name: "relocate", async execute() {
    await renameFusePath(fs, "/work", "/moved");
    await renameFusePath(fs, "/replacement", "/work");
    return { exitCode: 0 };
  } });
  const result = await shell.exec('say done 3>/work/first 4>"$(relocate)/work/second" 5>/work/third 1>&4');
  assert.deepEqual([result.exitCode, result.stdout, result.stderr], [0, "", ""]);
  for (const [path, contents] of [["/moved/first", ""], ["/work/second", "done\n"], ["/work/third", ""]]) {
    assert.equal(new TextDecoder().decode(await readFuseFile(fs, path!)), contents);
  }
  await assert.rejects(statFusePath(fs, "/moved/second"), { code: "ENOENT" });
});

test("sibling output symlinks keep the full namespace and earlier descriptors remain addressable", async t => {
  const { fs, shell } = setup();
  t.after(() => shell.dispose());
  await mkdirFusePath(fs, "/work");
  await symlinkFusePath(fs, "../outside", "/work/link");
  const result = await shell.exec('exec 3>/work/first 4>/work/link 5>/work/last; say first >&3; say link >&4; say last >&5; exec 3>&- 4>&- 5>&-');
  assert.deepEqual([result.exitCode, result.stdout, result.stderr], [0, "", ""]);
  for (const [path, contents] of [["/work/first", "first\n"], ["/outside", "link\n"], ["/work/last", "last\n"]]) {
    assert.equal(new TextDecoder().decode(await readFuseFile(fs, path!)), contents);
  }
});

for (const failure of ["missing", "cancel"]) test(`sibling redirects release parents and open handles after ${failure}`, async t => {
  const { fs, shell } = setup();
  t.after(() => shell.dispose());
  await mkdirFusePath(fs, "/work");
  const controller = new AbortController();
  const reason = new Error("cancel sibling open");
  const { lookup, create, forget, release } = fs;
  let references = 0;
  let handles = 0;
  fs.lookup = async (...args) => { const entry = await lookup(...args); references++; return entry; };
  fs.create = async (...args) => {
    const entry = await create!(...args);
    references++;
    if (++handles === 2 && failure === "cancel") controller.abort(reason);
    return entry;
  };
  fs.forget = async (ino, count) => { references -= count; await forget(ino, count); };
  fs.release = async (...args) => { await release(...args); handles--; };
  const execution = shell.exec('say never 3>/work/first 4>/work/second 5>/missing/third', { signal: controller.signal });
  if (failure === "cancel") await assert.rejects(execution, error => error === reason);
  else {
    const result = await execution;
    assert.equal(result.exitCode, 1);
    assert.equal(result.stdout, "");
    assert.match(result.stderr, /\/missing\/third: No such file or directory/);
  }
  assert.deepEqual([references, handles], [0, 0]);
});

test("sibling redirects preserve symlink follow authorization", async t => {
  const fs = createMemoryFuseFileSystem();
  await mkdirFusePath(fs, "/work");
  await symlinkFusePath(fs, "../outside", "/work/link");
  const confirmed: string[] = [];
  const confirmFollow = fs.confirmFollow;
  fs.confirmFollow = async (proof, options) => {
    confirmed.push(new TextDecoder().decode(proof.operand));
    assert.equal(proof.root, fs.root);
    assert.equal(proof.confined, false);
    return confirmFollow?.(proof, options);
  };
  const { shell } = setup({ fs });
  t.after(() => shell.dispose());
  const result = await shell.exec("say linked 3>/work/first 4>/work/link 1>&4");
  assert.deepEqual([result.exitCode, result.stdout, result.stderr], [0, "", ""]);
  assert.deepEqual(confirmed, ["/work/link"]);
  assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/outside")), "linked\n");
});

for (const pathLimits of [{ maxPathBytes: 10 }, { maxPathComponents: 2 }]) {
  test(`sibling redirects still enforce complete pathname limits ${JSON.stringify(pathLimits)}`, async t => {
    const fs = createMemoryFuseFileSystem();
    await mkdirFusePath(fs, "/work/d", { recursive: true });
    const { shell } = setup({ fs: { ...fs, pathLimits } });
    t.after(() => shell.dispose());
    const result = await shell.exec("say never 3>/work/a 4>/work/d/long");
    assert.equal(result.exitCode, 1);
    assert.match(result.stderr, /ENAMETOOLONG/);
    await assert.rejects(statFusePath(fs, "/work/d/long"), { code: "ENOENT" });
  });
}
