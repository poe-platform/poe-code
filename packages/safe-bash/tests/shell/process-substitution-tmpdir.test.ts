import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs/core";
import { FsError, mkdirFusePath, statFusePath, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { basicCommands } from "../../src/commands/basic.js";
import { Shell } from "../../src/shell/shell.js";

for (const depth of [1, 48]) for (const count of [1, 50]) {
  test(`output substitution resolves existing TMPDIR at depth ${depth} once for each of ${count} files`, async context => {
    const fs = createMemoryFuseFileSystem();
    const path = "/d".repeat(depth);
    await mkdirFusePath(fs, path, { recursive: true });
    const lookup = context.mock.method(fs, "lookup");
    const mkdir = context.mock.method(fs as typeof fs & Required<Pick<typeof fs, "mkdir">>, "mkdir");
    const forget = context.mock.method(fs, "forget");
    const create = context.mock.method(fs as typeof fs & Required<Pick<typeof fs, "createAnonymous">>, "createAnonymous");
    const release = context.mock.method(fs, "release");
    const shell = new Shell({ fs });
    shell.register(basicCommands().find(command => command.name === "echo")!);
    context.after(() => shell.dispose());

    const result = await shell.exec(`TMPDIR=${path}; for i in {1..${count}}; do echo hi > >(read -r x; [[ $x == hi ]]) || exit 1; done; echo "$i"`);

    assert.deepEqual([result.exitCode, result.stdout, result.stderr], [0, `${count}\n`, ""]);
    assert.equal(lookup.mock.callCount(), depth * count);
    assert.equal(mkdir.mock.callCount(), 0);
    assert.equal(create.mock.callCount(), count);
    assert.equal(release.mock.callCount(), count);
    assert.equal(forget.mock.calls.reduce((total, call) => total + call.arguments[1], 0), (depth + 1) * count);
  });
}

for (const [path, existing, expectedPath, created] of [
  ["/parent/missing/child", "/parent", "/parent/missing/child", 2],
  ["/", "/tmp", "/tmp", 0],
  ["/", undefined, "/tmp", 1],
] as const) {
  test(`output substitution prepares TMPDIR=${path} with ${existing ?? "no existing directory"}`, async context => {
    const fs = createMemoryFuseFileSystem();
    if (existing) await mkdirFusePath(fs, existing);
    const lookup = context.mock.method(fs, "lookup");
    const mkdir = context.mock.method(fs as typeof fs & Required<Pick<typeof fs, "mkdir">>, "mkdir");
    const forget = context.mock.method(fs, "forget");
    const create = context.mock.method(fs as typeof fs & Required<Pick<typeof fs, "createAnonymous">>, "createAnonymous");
    const release = context.mock.method(fs, "release");
    const shell = new Shell({ fs });
    shell.register(basicCommands().find(command => command.name === "echo")!);
    context.after(() => shell.dispose());

    const result = await shell.exec(`TMPDIR=${path}; echo hi > >(read -r x; echo "$x")`);

    assert.deepEqual([result.exitCode, result.stdout, result.stderr], [0, "hi\n", ""]);
    assert.equal(mkdir.mock.callCount(), created);
    assert.equal(create.mock.callCount(), 1);
    assert.equal(release.mock.callCount(), 1);
    const resolved = await Promise.allSettled(lookup.mock.calls.map(call => call.result));
    assert.equal(forget.mock.calls.reduce((total, call) => total + call.arguments[1], 0), resolved.filter(call => call.status === "fulfilled").length + created + 1);
    if (!created) assert.equal(lookup.mock.callCount(), 1);
    assert.equal(create.mock.calls[0]!.arguments[0], (await lookup.mock.calls.at(-1)!.result)!.ino);
    assert.equal((await statFusePath(fs, expectedPath)).type, "directory");
  });
}

for (const [path, code] of [["/file", "EEXIST"], ["/file/child", "ENOTDIR"]]) {
  test(`output substitution rejects non-directory TMPDIR=${path}`, async context => {
    const fs = createMemoryFuseFileSystem();
    await writeFuseFile(fs, "/file", new Uint8Array());
    const lookup = context.mock.method(fs, "lookup");
    const forget = context.mock.method(fs, "forget");
    const mkdir = context.mock.method(fs as typeof fs & Required<Pick<typeof fs, "mkdir">>, "mkdir");
    const create = context.mock.method(fs as typeof fs & Required<Pick<typeof fs, "createAnonymous">>, "createAnonymous");
    const shell = new Shell({ fs });
    context.after(() => shell.dispose());

    const result = await shell.exec(`TMPDIR=${path}; : > >(:)`);
    assert.equal(result.exitCode, 1);
    assert.ok(result.stderr.includes(code!), result.stderr);

    assert.equal(mkdir.mock.callCount(), 0);
    assert.equal(create.mock.callCount(), 0);
    assert.equal(forget.mock.calls.reduce((total, call) => total + call.arguments[1], 0), lookup.mock.callCount());
  });
}

for (const operation of ["createAnonymous", "write"] as const) {
  test(`output substitution releases TMPDIR resources when ${operation} fails`, async context => {
    const fs = createMemoryFuseFileSystem();
    await mkdirFusePath(fs, "/scratch");
    const lookup = context.mock.method(fs, "lookup");
    const forget = context.mock.method(fs, "forget");
    const release = context.mock.method(fs, "release");
    context.mock.method(fs as typeof fs & Required<Pick<typeof fs, typeof operation>>, operation, async () => { throw new FsError("EIO"); });
    const shell = new Shell({ fs });
    shell.register(basicCommands().find(command => command.name === "echo")!);
    context.after(() => shell.dispose());

    const execution = shell.exec("TMPDIR=/scratch; echo hi > >(read -r x)");
    if (operation === "write") await assert.rejects(execution, { code: "EIO" });
    else {
      const result = await execution;
      assert.equal(result.exitCode, 1);
      assert.ok(result.stderr.includes("EIO"), result.stderr);
    }

    const files = operation === "write" ? 1 : 0;
    assert.equal(release.mock.callCount(), files);
    assert.equal(forget.mock.calls.reduce((total, call) => total + call.arguments[1], 0), lookup.mock.callCount() + files);
  });
}
