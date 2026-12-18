import assert from "node:assert/strict";
import test from "node:test";
import { BytePath, createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { mkdirFusePath, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createCommandArguments, shellValueFromBytes, FsError, toByteSource, type CommandContext } from "safe-bash-contracts";
import { bindFileOutputBudget } from "safe-bash-contracts/filesystem-output";
import { createFindCommand } from "./index.js";

function fixture(args: string[]) {
  const fs = createMemoryFuseFileSystem();
  const controller = new AbortController();
  let stdout = "", stderr = "", live = 0, peak = 0;
  const context: CommandContext = {
    command: "find", args, cwd: "/", env: {}, fs, signal: controller.signal,
    stdin: toByteSource(""),
    stdout: { async write(bytes) { stdout += Buffer.from(bytes).toString(); } },
    stderr: { async write(bytes) { stderr += Buffer.from(bytes).toString(); } },
    memoryBudget: { reserve(bytes) {
      live += bytes; peak = Math.max(peak, live);
      return () => { live -= bytes; };
    } },
  };
  return { fs, context, controller, get stdout() { return stdout; }, get stderr() { return stderr; },
    get live() { return live; }, get peak() { return peak; } };
}

// GNU findutils 4.9.0: file actions create/truncate even when no path matches.
for (const action of ["-fprint", "-fprint0", "-fprintf"]) for (const matches of [false, true]) {
  test(`${action} truncates at setup and writes exact bytes with matches=${matches}`, async t => {
    const path = "/line\nbreak";
    const run = fixture([path, ...(matches ? [] : ["-false"]), action, "/out", ...(action === "-fprintf" ? ["[%p]\\000%d\\n"] : [])]);
    t.after(() => run.fs.destroy());
    await writeFuseFile(run.fs, path, new Uint8Array());
    await writeFuseFile(run.fs, "/out", Buffer.from("sentinel"));
    assert.equal((await createFindCommand().execute(run.context)).exitCode, 0, run.stderr);
    const expected = !matches ? "" : action === "-fprintf" ? `[${path}]\0${0}\n` : path + (action === "-fprint0" ? "\0" : "\n");
    assert.deepEqual(await readFuseFile(run.fs, "/out"), new Uint8Array(Buffer.from(expected)));
    assert.equal(run.stdout, "");
    assert.equal(run.live, 0);
  });
}

test("file actions create outputs with empty root input", async t => {
  const run = fixture(["-files0-from", "-", "-fprint", "/out"]);
  t.after(() => run.fs.destroy());
  assert.equal((await createFindCommand().execute(run.context)).exitCode, 0, run.stderr);
  assert.equal((await readFuseFile(run.fs, "/out")).length, 0);
  assert.equal(run.stdout, "");
  assert.equal(run.live, 0);
});

test("file actions share a target and preserve action order beside stdout", async t => {
  const run = fixture(["/", "-maxdepth", "0", "-fprint", "out", "-fprintf", "/out", "%p\\000", "-printf", "stdout", "-fprint0", "./out"]);
  t.after(() => run.fs.destroy());
  assert.equal((await createFindCommand().execute(run.context)).exitCode, 0, run.stderr);
  assert.deepEqual(await readFuseFile(run.fs, "/out"), new Uint8Array(Buffer.from("/\n/\0/\0")));
  assert.equal(run.stdout, "stdout");
  assert.equal(run.live, 0);
});

for (const failure of ["parse", "open", "write", "close", "abort"] as const) {
  test(`file actions release every acquired descriptor after ${failure} failure`, async t => {
    const run = fixture(["/", "-maxdepth", "0", "-fprint", "/out", ...(failure === "parse" ? ["-unsupported"] : failure === "open" ? ["-fprint", "/missing/out"] : [])]);
    t.after(() => run.fs.destroy());
    await writeFuseFile(run.fs, "/out", Buffer.from("sentinel"));
    const open = t.mock.method(run.fs, "open"), release = t.mock.method(run.fs, "release");
    const write = run.fs.write!.bind(run.fs);
    const reason = new FsError("EIO", { syscall: "write" });
    if (failure === "write" || failure === "abort") run.fs.write = async (...args) => {
      if (failure === "write") throw reason;
      const count = await write(...args);
      run.controller.abort(reason);
      return count;
    };
    if (failure === "close") run.fs.flush = async () => { throw reason; };
    if (failure === "abort") await assert.rejects(async () => createFindCommand().execute(run.context), error => error === reason);
    else assert.notEqual((await createFindCommand().execute(run.context)).exitCode, 0);
    assert.equal(release.mock.callCount(), open.mock.callCount());
    if (failure === "parse") {
      assert.equal(open.mock.callCount(), 0);
      assert.equal(new TextDecoder().decode(await readFuseFile(run.fs, "/out")), "sentinel");
    } else assert.ok(open.mock.callCount() > 0);
    assert.equal(run.stdout, "");
    assert.equal(run.live, 0);
  });
}

test("fprintf streams output larger than scratch and handles short writes", async t => {
  const run = fixture(["/", "-maxdepth", "0", "-fprintf", "/out", "%p".repeat(6000)]);
  t.after(() => run.fs.destroy());
  const write = run.fs.write!.bind(run.fs);
  const sizes: number[] = [];
  run.fs.write = async (ino, fh, offset, bytes, options) => {
    sizes.push(bytes.length);
    assert.ok(run.live >= bytes.length);
    return write(ino, fh, offset, bytes.subarray(0, 997), options);
  };
  assert.equal((await createFindCommand().execute(run.context)).exitCode, 0, run.stderr);
  assert.deepEqual(await readFuseFile(run.fs, "/out"), new Uint8Array(Buffer.from("/".repeat(6000))));
  assert.ok(sizes.length > 2);
  assert.ok(sizes.every(size => size <= 4096));
  assert.equal(run.stdout, "");
  assert.equal(run.live, 0);
});

for (const action of ["-fprint", "-fprint0", "-fprintf"]) test(`${action} preserves raw path and target bytes`, async t => {
  const run = fixture([]);
  t.after(() => run.fs.destroy());
  await writeFuseFile(run.fs, "/ff", new Uint8Array());
  await writeFuseFile(run.fs, "/fe", Buffer.from("sentinel"));
  const lookup = run.fs.lookup.bind(run.fs);
  run.fs.lookup = (parent, name, options) => lookup(parent,
    name.length === 1 && name[0]! >= 254 ? Buffer.from(name[0]!.toString(16)) : name, options);
  const values = createCommandArguments([shellValueFromBytes(Uint8Array.of(47, 255)), action,
    shellValueFromBytes(Uint8Array.of(47, 254)), ...(action === "-fprintf" ? ["%p\\000"] : [])]);
  assert.equal((await createFindCommand().execute({ ...run.context, args: values.args, argumentValues: values })).exitCode, 0, run.stderr);
  assert.deepEqual(await readFuseFile(run.fs, new BytePath(Uint8Array.of(47, 254))), Uint8Array.of(47, 255, action === "-fprint" ? 10 : 0));
  assert.equal(run.stdout, "");
  assert.equal(run.live, 0);
});

for (const args of [["-fprint"], ["-fprint0"], ["-fprintf"], ["-fprintf", "/out"], ["-fprintf", "/out", "%T"]]) {
  test(`file action validates operands: ${args.join(" ")}`, async t => {
    const run = fixture(["/", ...args]);
    t.after(() => run.fs.destroy());
    assert.equal((await createFindCommand().execute(run.context)).exitCode, 2);
    assert.equal(run.stdout, "");
    assert.equal(run.live, 0);
  });
}

test("file actions release descriptors when formatting memory admission fails", async t => {
  const run = fixture(["/", "-fprint", "/out"]);
  t.after(() => run.fs.destroy());
  await writeFuseFile(run.fs, "/out", new Uint8Array());
  const open = t.mock.method(run.fs, "open"), release = t.mock.method(run.fs, "release");
  const reason = new Error("memory denied");
  let attempts = 0;
  await assert.rejects(async () => createFindCommand().execute({ ...run.context, memoryBudget: { reserve(bytes) {
    if (++attempts === 2) throw reason;
    return run.context.memoryBudget!.reserve(bytes);
  } } }), error => error === reason);
  assert.ok(open.mock.callCount() > 0);
  assert.equal(open.mock.callCount(), release.mock.callCount());
  assert.equal(run.live, 0);
});

test("all file descriptors close even when the first close fails", async t => {
  const run = fixture(["/", "-maxdepth", "0", "-fprint", "/a", "-fprint", "/b"]);
  t.after(() => run.fs.destroy());
  for (const path of ["/a", "/b"]) await writeFuseFile(run.fs, path, new Uint8Array());
  const open = t.mock.method(run.fs, "open"), release = t.mock.method(run.fs, "release");
  run.fs.flush = async () => { throw new FsError("EIO"); };
  assert.equal((await createFindCommand().execute(run.context)).exitCode, 1);
  assert.equal(open.mock.callCount(), 2);
  assert.equal(release.mock.callCount(), 2);
  assert.equal(run.live, 0);
});

for (const limit of [1, 2]) test(`file output obeys the invocation output limit of ${limit} bytes`, async t => {
  const run = fixture(["/", "-maxdepth", "0", "-fprint", "/out"]);
  t.after(() => run.fs.destroy());
  const cleanups: (() => void | Promise<void>)[] = [];
  const context = { ...run.context, registerCleanup(cleanup: () => void | Promise<void>) { cleanups.push(cleanup); } };
  let charged = 0;
  bindFileOutputBudget(context, sink => sink, async (bytes, write) => {
    if (bytes.length > limit - charged) throw new FsError("EFBIG", { message: "output limit exceeded" });
    const count = await write();
    charged += count;
    return count;
  });
  try {
    assert.equal((await createFindCommand().execute(context)).exitCode, limit === 1 ? 1 : 0, run.stderr);
    assert.equal(charged, limit === 1 ? 0 : 2);
    assert.equal((await readFuseFile(run.fs, "/out")).length, charged);
    assert.equal(run.live, 0);
  } finally { for (const cleanup of cleanups) await cleanup(); }
});

test("file actions refresh metadata for later entries changed by output", async t => {
  const run = fixture(["/d", "-type", "f", "-fprint", "/d/b", "-printf", "%f:%s\\n"]);
  t.after(() => run.fs.destroy());
  await mkdirFusePath(run.fs, "/d");
  await writeFuseFile(run.fs, "/d/a", Uint8Array.of(1));
  await writeFuseFile(run.fs, "/d/b", new Uint8Array());
  assert.equal((await createFindCommand().execute(run.context)).exitCode, 0, run.stderr);
  assert.equal(run.stdout, "a:1\nb:5\n");
});
