import { readFuseDirectory, readFuseFile, renameFusePath, setattrFusePath, statFusePath, symlinkFusePath, writeFuseFile } from "@poe-code/safe-fs/runtime-core";

import assert from "node:assert/strict";
import test from "node:test";
import type { CommandContext } from "../../src/contracts/index.js";
import { Shell } from "../../src/shell/index.js";
import { agentCommands } from "../../src/plugins/index.js";
import { sedCommand } from "../../src/commands/text-programs/sed.js";
import { toByteSource } from "../../src/contracts/index.js";
import { editInPlace, prepareInPlace } from "../../src/commands/text-programs/inplace.js";
import { fixture } from "./helpers.js";

for (const suffix of ["", ".bak"]) {
  for (const phase of ["read", "publication", "backup"]) {
    if (phase === "backup" && !suffix) continue;
    test(`sed -i${suffix} refuses parent swap at ${phase}`, async t => {
      const relative = phase === "publication" ? "sub/file" : "file";
      const backing = await fixture({ ["visible/" + relative]: "old\n", ["/private/" + relative]: "secret\n", ["/private/" + relative + ".bak"]: "backup\n" });
      let swapped = false;
      const fs = backing;
      const swap = async () => {
        if (swapped) return;
        swapped = true;
        await renameFusePath(backing, "/work/visible", "/work/held");
        await symlinkFusePath(backing, "/private", "/work/visible");
      };
      if (phase === "read") {
        const read = fs.read.bind(fs);
        fs.read = async (...args) => { await swap(); return read(...args); };
      } else {
        const publish = fs.publish!.bind(fs);
        fs.publish = async (...args) => { await swap(); return publish(...args); };
      }
      const shell = new Shell({ fs, cwd: "/work" }).use(agentCommands());
      t.after(() => shell.dispose());
      const result = await shell.exec(`sed -i${suffix} 's/old/new/' visible/${relative}`);
      assert.equal(swapped, true, "race must reach the intended boundary");
      assert.equal(result.exitCode, 1, result.stderr);
      assert.equal(new TextDecoder().decode(await readFuseFile(backing, "/private/" + relative)), "secret\n");
      assert.equal(new TextDecoder().decode(await readFuseFile(backing, "/private/" + relative + ".bak")), "backup\n");
      assert.equal(new TextDecoder().decode(await readFuseFile(backing, "/work/held/" + relative)), "old\n");
    });
  }
}

test("sed refuses in-place edits without native publication before any output", async t => {
  const backing = await fixture({ file: "old\n", output: "keep" });
  const fs = new Proxy(backing, { get(target, property) {
    if (property === "publish") return undefined;
    const member: unknown = Reflect.get(target, property, target);
    return typeof member === "function" ? member.bind(target) : member;
  } });
  const shell = new Shell({ fs, cwd: "/work" }).use(agentCommands());
  t.after(() => shell.dispose());
  const result = await shell.exec("sed -i 's/old/new/;w output' file");
  assert.equal(result.exitCode, 1, result.stderr);
  assert.equal(new TextDecoder().decode(await readFuseFile(backing, "/work/file")), "old\n");
  assert.equal(new TextDecoder().decode(await readFuseFile(backing, "/work/output")), "keep");
});

test("sed refuses a backup symlink without changing its referent or the input", async t => {
  const backing = await fixture({ file: "old\n", secret: "keep\n" });
  await symlinkFusePath(backing, "/work/secret", "/work/file.bak");
  const shell = new Shell({ fs: backing, cwd: "/work" }).use(agentCommands());
  t.after(() => shell.dispose());
  const result = await shell.exec("sed -i.bak 's/old/new/' file");
  assert.equal(result.exitCode, 1, result.stderr);
  assert.equal(new TextDecoder().decode(await readFuseFile(backing, "/work/secret")), "keep\n");
  assert.equal(new TextDecoder().decode(await readFuseFile(backing, "/work/file")), "old\n");
});

test("sed acquires no reader if cleanup registration rejects", async () => {
  const backing = await fixture({ file: "old\n" });
  const fs = backing, open = fs.open.bind(fs);
  let opened = false;
  fs.open = async (...args) => { opened = true; return open(...args); };
  const result = await sedCommand().execute({
    command: "sed", args: ["-i", "s/old/new/", "file"], cwd: "/work", env: {}, fs,
    stdin: toByteSource(""), signal: new AbortController().signal,
    stdout: { async write() {} }, stderr: { async write() {} },
    registerCleanup() { throw new Error("invocation is closed"); },
  });
  assert.equal(result.exitCode, 1);
  assert.equal(opened, false);
  assert.equal(new TextDecoder().decode(await readFuseFile(backing, "/work/file")), "old\n");
});

for (const phase of ["read", "publication"]) {
  test(`sed refuses a replaced target at ${phase}`, async t => {
    const backing = await fixture({ file: "old\n", replacement: "keep\n" });
    let swapped = false;
    const fs = backing;
    const swap = async () => {
      if (swapped) return;
      swapped = true;
      await renameFusePath(backing, "/work/file", "/work/held");
      await renameFusePath(backing, "/work/replacement", "/work/file");
    };
    if (phase === "read") {
      const open = fs.open.bind(fs);
      fs.open = async (...args) => { await swap(); return open(...args); };
    } else {
      const publish = fs.publish!.bind(fs);
      fs.publish = async (...args) => { await swap(); return publish(...args); };
    }
    const shell = new Shell({ fs, cwd: "/work" }).use(agentCommands());
    t.after(() => shell.dispose());
    const result = await shell.exec("sed -i 's/old/new/' file");
    assert.equal(swapped, true);
    assert.equal(result.exitCode, 1, result.stderr);
    assert.equal(new TextDecoder().decode(await readFuseFile(backing, "/work/file")), "keep\n");
    assert.equal(new TextDecoder().decode(await readFuseFile(backing, "/work/held")), "old\n");
  });
}

test("sed in-place retains original backup bytes even after early quit", async t => {
  const backing = await fixture({ file: "first\nsecond\n", "file.bak": "previous" });
  const shell = new Shell({ fs: backing, cwd: "/work" }).use(agentCommands());
  t.after(() => shell.dispose());
  const result = await shell.exec("sed -i.bak 's/first/new/;q' file");
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(new TextDecoder().decode(await readFuseFile(backing, "/work/file")), "new\n");
  assert.equal(new TextDecoder().decode(await readFuseFile(backing, "/work/file.bak")), "first\nsecond\n");
});

for (const mode of [0o600, 0o644, 0o751]) {
  for (const existing of [false, true]) {
    test(`sed in-place preserves mode ${mode.toString(8)} in ${existing ? "replaced" : "new"} backups`, async t => {
      const backing = await fixture({ file: "first\nsecond\n" });
      await setattrFusePath(backing, "/work/file", {mode:mode});
      if (existing) await writeFuseFile(backing, "/work/file.bak", new TextEncoder().encode("previous"), { mode: 0o660 });
      const shell = new Shell({ fs: backing, cwd: "/work" }).use(agentCommands());
      t.after(() => shell.dispose());
      const result = await shell.exec("sed -i.bak 's/first/new/;q' file");
      assert.equal(result.exitCode, 0, result.stderr);
      assert.equal(new TextDecoder().decode(await readFuseFile(backing, "/work/file")), "new\n");
      assert.equal(new TextDecoder().decode(await readFuseFile(backing, "/work/file.bak")), "first\nsecond\n");
      assert.equal((await statFusePath(backing, "/work/file")).mode! & 0o7777, mode);
      assert.equal((await statFusePath(backing, "/work/file.bak")).mode! & 0o7777, mode);
    });
  }
}

for (const replacement of ["parent", "backup"] as const) {
  test(`sed atomic backup refuses a replaced ${replacement}`, async t => {
    const backing = await fixture({ "visible/file": "old\n", "visible/file.bak": "previous\n", "replacement/file": "private\n", "replacement/file.bak": "private backup\n" });
    await setattrFusePath(backing, "/work/visible/file", {mode:0o640});
    let swapped = false;
    const fs = backing, publish = fs.publish!.bind(fs);
    fs.publish = async (...args) => {
      swapped = true;
      if (replacement === "parent") {
        await renameFusePath(backing, "/work/visible", "/work/held");
        await renameFusePath(backing, "/work/replacement", "/work/visible");
      } else await renameFusePath(backing, "/work/replacement/file.bak", "/work/visible/file.bak");
      return publish(...args);
    };
    const shell = new Shell({ fs, cwd: "/work" }).use(agentCommands());
    t.after(() => shell.dispose());
    const execution = shell.exec("sed -i.bak 's/old/new/' visible/file");
    assert.equal((await execution).exitCode, 1);
    assert.equal(swapped, true);
    assert.equal(new TextDecoder().decode(await readFuseFile(backing, "/work/visible/file.bak")), "private backup\n");
    const original = replacement === "parent" ? "/work/held/file" : "/work/visible/file";
    assert.equal(new TextDecoder().decode(await readFuseFile(backing, original)), "old\n");
  });
}

for (const primary of [false, 0, "", null, new Error("publication failed")]) {
  for (const cleanupFails of [false, true]) {
    test(`sed atomic backup retains publication failure ${String(primary)} with cleanup failure ${cleanupFails}`, async () => {
      const backing = await fixture({ file: "old\n", "file.bak": "previous\n" });
      await setattrFusePath(backing, "/work/file", {mode:0o640});
      const cleanupFailure = new Error("cleanup failed");
      const fs = { ...backing }, release = fs.release.bind(fs);
      let released = false;
      fs.publish = async () => { throw primary; };
      fs.release = async (...args) => {
        await release(...args);
        released = true;
        if (cleanupFails) throw cleanupFailure;
      };
      const context: CommandContext = {
        command: "sed", args: [], cwd: "/work", env: {}, fs, stdin: toByteSource(""),
        signal: new AbortController().signal, stdout: { async write() {} }, stderr: { async write() {} },
      };
      const [target] = await prepareInPlace(context, ["file"], ".bak");
      await assert.rejects(editInPlace(context, target!, ".bak", async () => ({
        data: new TextEncoder().encode("new\n"), result: 0,
      })), error => {
        if (!cleanupFails) return Object.is(error, primary);
        assert.ok(error instanceof AggregateError);
        assert.deepEqual(error.errors, [primary, cleanupFailure]);
        return true;
      });
      assert.equal(released, true);
      assert.equal(new TextDecoder().decode(await readFuseFile(backing, "/work/file")), "old\n");
      assert.equal(new TextDecoder().decode(await readFuseFile(backing, "/work/file.bak")), "previous\n");
    });
  }
}

for (const reason of [false, 0, "", null]) {
  test(`sed atomic backup cleans admitted publication after cancellation ${JSON.stringify(reason)}`, async t => {
    const backing = await fixture({ file: "old\n", "file.bak": "previous\n" });
    await setattrFusePath(backing, "/work/file", {mode:0o640});
    const caller = new AbortController();
    let staged = false;
    const fs = backing, publish = fs.publish!.bind(fs);
    fs.publish = async (parent, name, source, options) => {
      const cancelledSource = { async *[Symbol.asyncIterator]() {
        for await (const chunk of source) {
          staged = true;
          caller.abort(reason);
          yield chunk;
        }
      } };
      return publish(parent, name, cancelledSource, options);
    };
    const shell = new Shell({ fs, cwd: "/work" }).use(agentCommands());
    t.after(() => shell.dispose());
    await assert.rejects(shell.exec("sed -i.bak 's/old/new/' file", { signal: caller.signal }), error => Object.is(error, reason));
    assert.equal(staged, true);
    assert.deepEqual((await readFuseDirectory(backing, "/work")).map(entry => Buffer.from(entry.name).toString("utf8")).sort(), ["file", "file.bak"]);
    assert.equal(new TextDecoder().decode(await readFuseFile(backing, "/work/file")), "old\n");
    assert.equal(new TextDecoder().decode(await readFuseFile(backing, "/work/file.bak")), "previous\n");
  });
}

for (const operand of ["file/", "file/."]) {
  test(`sed in-place preserves directory traversal checks for ${operand}`, async t => {
    const backing = await fixture({ file: "old\n" });
    const shell = new Shell({ fs: backing, cwd: "/work" }).use(agentCommands());
    t.after(() => shell.dispose());
    const result = await shell.exec(`sed -i 's/old/new/' ${operand}`);
    assert.equal(result.exitCode, 1, result.stderr);
    assert.equal(new TextDecoder().decode(await readFuseFile(backing, "/work/file")), "old\n");
  });
}
