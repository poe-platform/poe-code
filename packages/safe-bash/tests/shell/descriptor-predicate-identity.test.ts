import assert from "node:assert/strict";
import test from "node:test";
import { createMountFuseFileSystem, linkFusePath, mkdirFusePath, symlinkFusePath, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { evaluateFilePredicate } from "../../src/commands/file-predicates.js";
import { openCommandFile } from "../../src/contracts/filesystem-descriptor.js";
import { FsError } from "../../src/contracts/index.js";
import { descriptorFileSystems, sameDescriptorFile } from "../../src/shell/descriptor-filesystem.js";
import { predicateCommands } from "../../src/commands/predicates.js";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { setup } from "./helpers.js";

for (const [left, right, status, walks, metadata] of [
  ["/dev/fd/3", "other", 1, 1, 1],
  ["other", "/dev/fd/3", 1, 1, 1],
  ["/dev/fd/3", "/dev/fd/4", 1, 0, 2],
  ["/dev/fd/3", "/dev/fd/5", 0, 0, 2],
  ["/dev/fd/3", "hardlink", 0, 1, 1],
  ["/dev/fd/9", "other", 1, 0, 0],
  ["other", "/dev/fd/9", 1, 1, 0],
  ["/dev/fd/3", "missing", 1, 1, 1],
  ["missing", "/dev/fd/3", 1, 1, 0],
] as const) {
  test(`descriptor identity acquires each operand once: ${left} -ef ${right}`, async t => {
    const { fs, shell } = setup();
    t.after(() => shell.dispose());
    const directory = "/d".repeat(48);
    await mkdirFusePath(fs, directory, { recursive: true });
    await writeFuseFile(fs, `${directory}/file`, new Uint8Array([1]));
    await writeFuseFile(fs, `${directory}/other`, new Uint8Array([2]));
    await linkFusePath(fs, `${directory}/file`, `${directory}/hardlink`);
    let retained = 0;
    const originalLookup = fs.lookup.bind(fs);
    const lookup = t.mock.method(fs, "lookup", async (...args: Parameters<typeof fs.lookup>) => {
      const entry = await originalLookup(...args);
      retained++;
      return entry;
    });
    const forget = t.mock.method(fs, "forget");
    const getattr = t.mock.method(fs, "getattr");
    shell.commands.register({ name: "reset-counts", execute() {
      retained = 0;
      lookup.mock.resetCalls();
      forget.mock.resetCalls();
      getattr.mock.resetCalls();
      return { exitCode: 0 };
    } });
    const path = (operand: string) => operand.startsWith("/") ? operand : `${directory}/${operand}`;
    const result = await shell.exec(`exec 3<${directory}/file 4<${directory}/other 5<&3 9<&-; reset-counts; for ((i=0;i<3;i++)); do [[ ${path(left)} -ef ${path(right)} ]]; done`);
    assert.equal(result.exitCode, status);
    assert.equal(result.stderr, "");
    assert.equal(lookup.mock.callCount(), 3 * walks * 49, "one walk per pathname");
    assert.equal(forget.mock.calls.reduce((count, call) => count + call.arguments[1], 0), retained, "balanced lookup references");
    assert.equal(getattr.mock.callCount(), 3 * metadata, "one metadata read per descriptor");
  });
}

for (const [command, closing] of [["[[", "]]"], ["test", ""], ["[", "]"]] as const) {
  test(`${command} descriptor identity preserves missing paths and aliases`, async t => {
    const { fs, shell } = setup();
    t.after(() => shell.dispose());
    for (const definition of predicateCommands()) shell.commands.register(definition);
    await writeFuseFile(fs, "/file", new Uint8Array([1]));
    await symlinkFusePath(fs, "file", "/alias");
    await symlinkFusePath(fs, "missing", "/dangling");
    await symlinkFusePath(fs, "loop", "/loop");
    for (const [left, right, status] of [
      ["/dev/fd/3", "alias", 0], ["alias", "/dev/fd/3", 0],
      ["/dev/stdin", "file", 0], ["file", "/dev/stdin", 0],
      ["/dev/fd/3", "missing", 1], ["missing", "/dev/fd/3", 1],
      ["/dev/fd/3", "file/child", 1], ["file/child", "/dev/fd/3", 1],
      ["/dev/fd/3", "dangling", 1], ["dangling", "/dev/fd/3", 1],
      ["/dev/fd/3", "loop", 1], ["loop", "/dev/fd/3", 1],
      ["missing", "/dev/stdout", 1], ["/dev/fd/9", "/dev/stdout", 1],
    ] as const) {
      const source = `exec 3<file 0<&3 9<&-; ${command} ${left} -ef ${right} ${closing}`;
      const result = await shell.exec(source);
      assert.equal(result.exitCode, status, source);
      assert.equal(result.stderr, "", source);
    }
  });
}

for (const code of ["EACCES", "EIO", "cancel"] as const) {
  test(`descriptor identity releases a partially resolved path on ${code}`, async t => {
    const { fs, shell } = setup();
    t.after(() => shell.dispose());
    await mkdirFusePath(fs, "/directory");
    await writeFuseFile(fs, "/file", new Uint8Array([1]));
    const file = await openCommandFile({ fs, signal: new AbortController().signal }, "/file", { flag: "r" });
    t.after(() => file.release());
    descriptorFileSystems.set(file, fs);
    const io = { descriptors: new Map([[3, { file }]]) };
    const controller = new AbortController();
    const reason = new FsError(code === "cancel" ? "ENOENT" : code);
    const originalLookup = fs.lookup.bind(fs);
    let retained = 0;
    t.mock.method(fs, "lookup", async (...args: Parameters<typeof fs.lookup>) => {
      if (new TextDecoder().decode(args[1]) === "refused") {
        if (code === "cancel") controller.abort(reason);
        throw reason;
      }
      const entry = await originalLookup(...args);
      retained++;
      return entry;
    });
    const forget = t.mock.method(fs, "forget");
    const context = { fs, cwd: "/", signal: controller.signal, shellPredicates: {
      descriptorStat: () => file.getattr({ signal: controller.signal }),
      sameFile: (left: string, right: string) => sameDescriptorFile(fs, io, left, right, controller.signal),
    } };
    const result = evaluateFilePredicate(context, "-ef", "/dev/fd/3", "/directory/refused");
    if (code === "EACCES") assert.equal(await result, false);
    else if (code === "cancel") await assert.rejects(result, error => error === reason);
    else await assert.rejects(result, { code: "EIO" });
    assert.equal(retained, 1);
    assert.equal(forget.mock.calls.reduce((count, call) => count + call.arguments[1], 0), retained);
  });
}

test("descriptor identity keeps filesystem ownership across mounted aliases and scopes", async t => {
  const backing = createMemoryFuseFileSystem();
  const other = createMemoryFuseFileSystem();
  await writeFuseFile(backing, "/file", new Uint8Array([1]));
  await writeFuseFile(other, "/file", new Uint8Array([1]));
  const fs = createMountFuseFileSystem([
    { path: "/", core: backing, readOnly: false },
    { path: "/alias", core: backing, readOnly: false },
    { path: "/other", core: other, readOnly: false },
  ]);
  const { shell } = setup({ fs });
  t.after(async () => { await shell.dispose(); await fs.destroy(); });
  const result = await shell.exec(`exec 3<file 4</alias/file 5</other/file
    umask 077
    [[ /dev/fd/3 -ef /alias/file ]]; say $?
    [[ /dev/fd/3 -ef /other/file ]]; say $?
    ( [[ /dev/fd/3 -ef /dev/fd/4 ]]; say $? )
    [[ /dev/fd/3 -ef /dev/fd/5 ]]; say $?`);
  assert.equal(result.exitCode, 0);
  assert.equal(result.stderr, "");
  assert.equal(result.stdout, "0\n1\n0\n1\n");
});
