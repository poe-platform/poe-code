import assert from "node:assert/strict";
import test from "node:test";
import { mkdirFusePath, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { basicCommands } from "../../src/commands/basic.js";
import { setup } from "./helpers.js";

// GNU Bash 5.2.21 with LC_ALL=C: a POSIX PATH miss prints nothing and exits 1.
for (const command of ["source", "."]) {
  test(`${command} in POSIX mode stops after a PATH miss without sourcing cwd`, async t => {
    const { shell, fs } = setup({ cwd: "/work", env: { LC_ALL: "C" } });
    t.after(() => shell.dispose());
    for (const builtin of basicCommands()) shell.commands.register(builtin);
    await mkdirFusePath(fs, "/work/dir", { recursive: true });
    await writeFuseFile(fs, "/work/src", new TextEncoder().encode('echo "$1"; echo changed >marker; return 7\n'));
    await writeFuseFile(fs, "/work/marker", new TextEncoder().encode("original\n"));

    const result = await shell.exec(`set -o posix; PATH=dir; ${command} src X; echo published`);

    assert.equal(result.stdout, "");
    assert.equal(result.exitCode, 1);
    assert.ok(result.stderr.includes(`${command}: src: file not found`));
    assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/work/marker")), "original\n");
  });
}

for (const [before, path, filename, selected] of [
  ["set -o posix", "dir", "./src", "cwd"],
  ["set -o posix", "dir", "found", "path"],
  ["set -o posix", "dir:.", "src", "cwd"],
  ["set -o posix; shopt -u sourcepath", "dir", "src", "cwd"],
  [":", "dir", "src", "cwd"],
]) {
  test(`source preserves lookup and return status: ${before}; PATH=${path}; source ${filename}`, async t => {
    const { shell, fs } = setup({ cwd: "/work", env: { LC_ALL: "C" } });
    t.after(() => shell.dispose());
    for (const builtin of basicCommands()) shell.commands.register(builtin);
    await mkdirFusePath(fs, "/work/dir", { recursive: true });
    await writeFuseFile(fs, "/work/src", new TextEncoder().encode('selected=cwd; echo "$1"; return 7\n'));
    await writeFuseFile(fs, "/work/dir/found", new TextEncoder().encode('selected=path; echo "$1"; return 7\n'));

    const result = await shell.exec(`${before}; PATH=${path}; set -- caller; source ${filename} X; echo "$?:$selected:$1"`);

    assert.equal(result.stdout, `X\n7:${selected}:caller\n`);
    assert.equal(result.stderr, "");
    assert.equal(result.exitCode, 0);
  });
}
