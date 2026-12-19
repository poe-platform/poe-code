import assert from "node:assert/strict";
import test from "node:test";
import { mkdirFusePath, readFuseFile, renameFusePath, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { setup } from "./helpers.js";

for (const count of [1, 100, 1000]) {
  test(`registering ${count} functions pins cwd only once`, async context => {
    const { fs, shell } = setup({ cwd: "/work" });
    context.after(() => shell.dispose());
    await mkdirFusePath(fs, "/work");
    let paths = 0;
    let lookups = 0;
    let forgotten = 0;
    const { getpath, lookup, forget } = fs;
    fs.getpath = (...args) => { paths++; return getpath!(...args); };
    fs.lookup = (...args) => { lookups++; return lookup(...args); };
    fs.forget = (...args) => { forgotten += args[1]; return forget(...args); };
    const source = Array.from({ length: count }, (_, index) => `fn${index}() { say ${index}; }`).join("\n");
    const result = await shell.exec(source);
    assert.deepEqual([result.exitCode, result.stdout, result.stderr], [0, "", ""]);
    assert.equal(paths, 1, "only the initial directory pin resolves cwd");
    assert.equal(lookups, 1, "the initial directory is retained");
    assert.equal(forgotten, lookups, "execution releases its directory reference");
  });
}

test("registered functions remain callable", async context => {
  const { shell } = setup();
  context.after(() => shell.dispose());
  const definitions = Array.from({ length: 100 }, (_, index) => `fn${index}() { say ${index}; }`);
  const calls = Array.from({ length: 100 }, (_, index) => `fn${index}`);
  const result = await shell.exec([...definitions, ...calls].join("\n"));
  assert.deepEqual([result.exitCode, result.stdout, result.stderr], [0, Array.from({ length: 100 }, (_, index) => `${index}\n`).join(""), ""]);
});

for (const call of ["read_note >result", "read_note"]) {
  test(`function registration preserves renamed cwd and deferred body redirects: ${call}`, async context => {
    const { fs, shell } = setup({ cwd: "/work" });
    context.after(() => shell.dispose());
    await mkdirFusePath(fs, "/work");
    await mkdirFusePath(fs, "/replacement");
    await writeFuseFile(fs, "/work/note", new TextEncoder().encode("original"));
    await writeFuseFile(fs, "/replacement/note", new TextEncoder().encode("wrong"));
    shell.register({ name: "relocate", async execute() {
      await renameFusePath(fs, "/work", "/moved");
      await renameFusePath(fs, "/replacement", "/work");
      return { exitCode: 0 };
    } });
    const bodyRedirect = call === "read_note" ? " >result" : "";
    const result = await shell.exec(`first() { :; }; relocate; read_note() { say "$(<note)"; }${bodyRedirect}; last() { :; }; ${call}; pwd -P`);
    assert.deepEqual([result.exitCode, result.stdout, result.stderr], [0, "/moved\n", ""]);
    assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/moved/result")), "original\n");
    await assert.rejects(readFuseFile(fs, "/work/result"), { code: "ENOENT" });
  });
}
