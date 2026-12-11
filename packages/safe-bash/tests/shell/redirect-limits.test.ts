import { mkdirFusePath, readFuseFile, setattrFusePath, statFusePath, writeFuseFile } from "@poe-code/safe-fs/runtime-core";


import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";
import { cloudflareWorkerLimits, ShellLimitError, type ShellLimits } from "../../src/shell/index.js";
import { setup } from "./helpers.js";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { createMountFuseFileSystem } from "@poe-code/safe-fs/core";
import { streamCommands } from "../../src/commands/streams.js";
import { standardCommands } from "../../src/commands/index.js";
import { textProgramCommands } from "../../src/commands/text-programs/index.js";
import { Shell } from "../../src/shell/index.js";

function fixture(t: TestContext, limits: ShellLimits = {}) {
  const instance = setup({ limits });
  t.after(() => instance.shell.dispose());
  return instance;
}

const redirectLimit = (error: unknown): boolean => error instanceof ShellLimitError && error.limit === "maxRedirects";

test("synchronous null redirects count Unicode output bytes without a host Buffer", async t => {
  const { shell } = fixture(t);
  shell.use(standardCommands());
  const source = 'for ((i=0; i<3; i++)); do printf "é🦊"; done >/dev/null';
  const hostBuffer = globalThis.Buffer;
  Reflect.set(globalThis, "Buffer", undefined);
  try {
    const result = await shell.exec(source, { limits: { maxOutputBytes: 18 } });
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stdout, "");
    assert.equal(result.stderr, "");
    await assert.rejects(shell.exec(source, { limits: { maxOutputBytes: 17 } }),
      error => error instanceof ShellLimitError && error.limit === "maxOutputBytes");
  } finally { Reflect.set(globalThis, "Buffer", hostBuffer); }
});

for (const command of ["sort -o /out /input", "uniq /input /out"]) {
  test(`${command} shares the output budget`, async t => {
    const fs = createMemoryFuseFileSystem();
    await writeFuseFile(fs, "/input", new TextEncoder().encode("a\nb\n"));
    const shell = new Shell({ fs: fs }).use(standardCommands());
    t.after(() => shell.dispose());
    assert.equal((await shell.exec(command, { limits: { maxOutputBytes: 4 } })).exitCode, 0);
    assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/out")), "a\nb\n");
    await assert.rejects(shell.exec(command, { limits: { maxOutputBytes: 3 } }),
      error => error instanceof ShellLimitError && error.limit === "maxOutputBytes");
    await assert.rejects(shell.exec(`printf x; ${command}`, { limits: { maxOutputBytes: 4 } }),
      error => error instanceof ShellLimitError && error.limit === "maxOutputBytes");
  });
}

for (const name of ["fd-writer", "wc"]) {
  test(`direct and admitted writes share a finite output budget for ${name}`, async t => {
    const { shell, fs } = fixture(t, { maxOutputBytes: 5 });
    shell.register({ name, async execute(context) {
      await context.stdout.write(new TextEncoder().encode("ab"));
      assert.ok(context.admittedHandles);
      const lease = await context.admittedHandles.acquire(1, ["write"], context.signal);
      try {
        await lease.write!(new TextEncoder().encode("cde"), context.signal);
        await lease.write!(new TextEncoder().encode("f"), context.signal);
      } finally { await lease.close(); }
      return { exitCode: 0 };
    } });
    await assert.rejects(shell.exec(`{ ${name} > /out; }`), error => error instanceof ShellLimitError && error.limit === "maxOutputBytes");
    assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/out")), "abcde");
  });
}

for (const options of ["--parents", "-p"]) {
  test(`mkdir ${options} does not double charge completed operands on failure`, async t => {
    const fs = createMemoryFuseFileSystem();
    await mkdirFusePath(fs, "/work");
    await writeFuseFile(fs, "/work/file", new TextEncoder().encode("preserved"));
    const mkdir = t.mock.method(fs, "mkdir", {});
    const shell = new Shell({ fs: fs, limits: { maxFileSystemOperations: 64 } }).use(standardCommands());
    t.after(() => shell.dispose());
    const result = await shell.exec(`mkdir ${options} /work/one /work/two /work/three /work/file`);
    assert.equal(result.exitCode, 1);
    assert.equal(result.stdout, "");
    assert.equal(result.stderr, "mkdir: EEXIST: file already exists, mkdir '/work/file'\n");
    assert.deepEqual(mkdir.mock.calls.map(call => {
      const name = call.arguments[1];
      assert.ok(name instanceof Uint8Array);
      return new TextDecoder().decode(name);
    }), ["one", "two", "three"]);
    for (const name of ["one", "two", "three"]) assert.equal((await statFusePath(fs, `/work/${name}`)).type, "directory");
    assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/work/file")), "preserved");
  });
}

for (const options of ["--recursive --force", "-rf"]) {
  test(`rm ${options} does not double charge completed operands on failure`, async t => {
    const fs = createMemoryFuseFileSystem();
    await writeFuseFile(fs, "/one", new Uint8Array(1));
    await writeFuseFile(fs, "/two", new Uint8Array(1));
    await mkdirFusePath(fs, "/sealed");
    await writeFuseFile(fs, "/sealed/keep", new TextEncoder().encode("preserved"));
    await setattrFusePath(fs, "/sealed", { mode: 0o555 });
    const unlink = t.mock.method(fs, "unlink", {});
    const shell = new Shell({ fs: fs, limits: { maxFileSystemOperations: 64 } }).use(standardCommands());
    t.after(() => shell.dispose());
    const result = await shell.exec(`rm ${options} /one /two /sealed/keep`);
    assert.equal(result.exitCode, 1);
    assert.equal(result.stdout, "");
    assert.match(result.stderr, /[Pp]ermission denied/u);
    assert.deepEqual(unlink.mock.calls.map(call => {
      const name = call.arguments[1];
      assert.ok(name instanceof Uint8Array);
      return new TextDecoder().decode(name);
    }), ["one", "two", "keep"]);
    for (const path of ["/one", "/two"]) await assert.rejects(statFusePath(fs, path), { code: "ENOENT" });
    assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/sealed/keep")), "preserved");
  });
}

for (const prefix of ["command ", ""]) {
  test(`${prefix}head redirect enforces the finite filesystem operation budget`, async t => {
    const fs = createMemoryFuseFileSystem();
    await writeFuseFile(fs, "/input", new TextEncoder().encode("first\nsecond\n"));
    const shell = new Shell({ fs: fs, limits: { maxFileSystemOperations: 5 } }).use(standardCommands());
    t.after(() => shell.dispose());
    await assert.rejects(shell.exec(`${prefix}head -n 1 /input > /out`), error => error instanceof ShellLimitError && error.limit === "maxFileSystemOperations");
    assert.equal((await statFusePath(fs, "/out")).size, 0n);
  });
}

for (const source of [
  "echo hello > /a/b/c/out",
  "printf hello >> /a/b/c/out",
  'sed "s/hello/world/" /input > /a/b/c/out',
  "awk '{ print }' /input >> /a/b/c/out",
  "for ((i=0; i<2; i++)); do echo hello > /a/b/c/out$i; done",
  "for ((i=0; i<2; i++)); do printf hello >> /a/b/c/out$i; done",
]) {
  test(`pathname component admission precedes optimized redirect effects: ${source}`, async t => {
    const { shell, fs } = fixture(t, { maxPathnameComponents: 2 });
    shell.use(standardCommands()).use(textProgramCommands());
    await mkdirFusePath(fs, "/a/b/c", { recursive: true });
    await writeFuseFile(fs, "/input", new TextEncoder().encode("hello\n"));
    for (const path of ["/a/b/c/out", "/a/b/c/out0", "/a/b/c/out1"]) {
      await writeFuseFile(fs, path, new TextEncoder().encode("preserved\n"));
    }
    const result = await shell.exec(source);
    assert.equal(result.exitCode, 1);
    assert.match(result.stderr, /ENAMETOOLONG/u);
    for (const path of ["/a/b/c/out", "/a/b/c/out0", "/a/b/c/out1"]) {
      assert.equal(new TextDecoder().decode(await readFuseFile(fs, path)), "preserved\n");
    }
    assert.equal((await shell.exec("echo admitted > /a/out")).exitCode, 0);
    assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/a/out")), "admitted\n");
  });
}

test("zero redirect capacity permits commands and ordinary pipelines but rejects one redirect", async t => {
  const { shell } = fixture(t, { maxRedirects: 0 });
  assert.equal((await shell.exec(":; { :; }; (:); : | :")).exitCode, 0);
  await assert.rejects(shell.exec(": 3<&0"), redirectLimit);
});

test("zero redirect capacity rejects memory output before truncating or creating files", async t => {
  const { shell, fs, commands } = fixture(t, { maxRedirects: 0 });
  const wc = streamCommands().find(command => command.name === "wc");
  assert.ok(wc);
  commands.register(wc);
  const original = new TextEncoder().encode("preserved output\n");
  await writeFuseFile(fs, "/existing", original);

  await assert.rejects(shell.exec("wc -l > /existing"), redirectLimit);
  assert.deepEqual(await readFuseFile(fs, "/existing"), original);
  await assert.rejects(shell.exec("wc -l > /created"), redirectLimit);
  await assert.rejects(statFusePath(fs, "/created"), { code: "ENOENT" });
});

test("exact redirect capacity counts operations even when the descriptor and target repeat", async t => {
  const { shell, fs } = fixture(t, { maxRedirects: 2 });
  await writeFuseFile(fs, "/input", new Uint8Array());
  const open = t.mock.method(fs, "open");
  assert.equal((await shell.exec(": 3<input 3<input")).exitCode, 0);
  assert.equal(open.mock.callCount(), 2);
  open.mock.resetCalls();
  await assert.rejects(shell.exec(": 3<input 3<input 3<input"), redirectLimit);
  assert.equal(open.mock.callCount(), 0);
});

test("explicit Worker profile admits 64 redirects and rejects 65", async t => {
  assert.equal(cloudflareWorkerLimits.maxRedirects, 64);
  const { shell } = fixture(t, cloudflareWorkerLimits);
  assert.equal((await shell.exec(": " + Array(64).fill("3<&0").join(" "))).exitCode, 0);
  await assert.rejects(shell.exec(": " + Array(65).fill("3<&0").join(" ")), redirectLimit);
});

for (const command of [":", "", "{ :; }", "(:)", "if true; then :; fi", "while false; do :; done", "for value in one; do :; done", "[[ x ]]", "((1))"]) {
  test(`redirect admission covers ${command || "redirect-only command"}`, async t => {
    const { shell } = fixture(t, { maxRedirects: 1 });
    assert.equal((await shell.exec(`${command} 3<&0`)).exitCode, 0);
    await assert.rejects(shell.exec(`${command} 3<&0 3<&0`), redirectLimit);
  });
}

for (const redirects of ["3<$(target) 4<input", ">$(target) >out", "<<<$(target) <<<word"]) {
  test(`over-cap rejection precedes target expansion and redirect IO: ${redirects}`, async t => {
    const { shell, fs, commands } = fixture(t, { maxRedirects: 1 });
    await writeFuseFile(fs, "/input", new Uint8Array());
    let expanded = 0, executed = 0;
    commands.register({ name: "target", async execute({ stdout }) { expanded++; await stdout.write(new TextEncoder().encode("input")); return { exitCode: 0 }; } });
    commands.register({ name: "body", execute() { executed++; return { exitCode: 0 }; } });
    const open = t.mock.method(fs, "open"), create = t.mock.method(fs, "create", {}), write = t.mock.method(fs, "write", {}), read = t.mock.method(fs, "read");
    await assert.rejects(shell.exec(`body ${redirects}`), redirectLimit);
    assert.equal(expanded, 0);
    assert.equal(executed, 0);
    for (const operation of [open, create, write, read]) assert.equal(operation.mock.callCount(), 0);
  });
}

test("here-documents count before expansion and implicit pipe-stderr duplication counts once", async t => {
  const { shell, commands } = fixture(t, { maxRedirects: 1 });
  let expanded = 0;
  commands.register({ name: "target", execute() { expanded++; return { exitCode: 0 }; } });
  await assert.rejects(shell.exec(": 3<<FIRST 4<<SECOND\n$(target)\nFIRST\nsecond\nSECOND\n"), redirectLimit);
  assert.equal(expanded, 0);
  assert.equal((await shell.exec(": |& :")).exitCode, 0);
  await assert.rejects(shell.exec(": |& :", { limits: { maxRedirects: 0 } }), redirectLimit);
  await assert.rejects(shell.exec(": 3<&0 |& :"), redirectLimit);
});

test("redirect capacity is reused by sequential invocations and independently nested lists", async t => {
  const { shell } = fixture(t, { maxRedirects: 1 });
  for (const source of [": 3<&0; : 3<&0", "{ : 3<&0; } 4<&0", "(: 3<&0) 4<&0", "for value in one two; do : 3<&0; done"]) {
    assert.equal((await shell.exec(source)).exitCode, 0, source);
  }
  assert.equal((await shell.exec(": 3<&0")).exitCode, 0);
  assert.equal((await shell.exec(": 3<&0")).exitCode, 0);
});

test("function-body redirects are admitted on invocation and eval retains the limit", async t => {
  const { shell } = fixture(t, { maxRedirects: 1 });
  assert.equal((await shell.exec("f() { :; } 3<&0 3<&0")).exitCode, 0);
  await assert.rejects(shell.exec("f() { :; } 3<&0 3<&0; f"), redirectLimit);
  await assert.rejects(shell.exec("eval ': 3<&0 3<&0'"), redirectLimit);
  await assert.rejects(shell.exec("say \"$(: 3<&0 3<&0)\""), redirectLimit);
});

test("source and sh command lists inherit redirect admission", async t => {
  const { shell, fs } = fixture(t, { maxRedirects: 1 });
  await writeFuseFile(fs, "/script", new TextEncoder().encode(": 3<&0 3<&0"));
  await assert.rejects(shell.exec(". /script"), redirectLimit);
  await assert.rejects(shell.exec("sh /script"), redirectLimit);
});

test("literal invoke argv is not redirection syntax but invoked eval is admitted", async t => {
  const { shell, commands } = fixture(t, { maxRedirects: 0 });
  commands.register({ name: "literal", async execute(context) {
    assert.ok(context.invoke);
    return context.invoke("args", ["3<&0", "3<&0"]);
  } });
  commands.register({ name: "nested", async execute(context) {
    assert.ok(context.invoke);
    return context.invoke("eval", [": 3<&0"]);
  } });
  assert.equal((await shell.exec("literal")).stdout, '["3<&0","3<&0"]');
  await assert.rejects(shell.exec("nested"), redirectLimit);
});

test("execution overrides are local and redirect limits reject invalid numeric settings", async t => {
  const { shell } = fixture(t, { maxRedirects: 0 });
  assert.equal((await shell.exec(": 3<&0", { limits: { maxRedirects: 1 } })).exitCode, 0);
  await assert.rejects(shell.exec(": 3<&0"), redirectLimit);
  assert.equal((await shell.exec(": 3<&0", { limits: { maxRedirects: Infinity } })).exitCode, 0);
  for (const maxRedirects of [-1, 0.5, NaN, Number.MAX_SAFE_INTEGER + 1]) {
    assert.throws(() => setup({ limits: { maxRedirects } }), RangeError);
    await assert.rejects(shell.exec(":", { limits: { maxRedirects } }), RangeError);
  }
});

test("below-cap redirects preserve left-to-right effects and stop after the first failure", async t => {
  const { shell, fs } = fixture(t, { maxRedirects: 3 });
  assert.equal((await shell.exec("say final >first >second")).exitCode, 0);
  assert.equal((await readFuseFile(fs, "/first")).length, 0);
  assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/second")), "final\n");
  const result = await shell.exec(": >created 3<missing >never");
  assert.equal(result.exitCode, 1);
  assert.equal((await statFusePath(fs, "/created")).type, "file");
  await assert.rejects(statFusePath(fs, "/never"), { code: "ENOENT" });
});

test("below-cap inputs acquire independent handles without reading before consumption", async t => {
  const { shell, fs } = fixture(t, { maxRedirects: 3, maxInputBytes: 8 });
  await writeFuseFile(fs, "/input", new Uint8Array(8));
  const open = t.mock.method(fs, "open");
  const read = t.mock.method(fs, "read");
  assert.equal((await shell.exec(": 3<input 3<input 3<input")).exitCode, 0);
  assert.equal(open.mock.callCount(), 3);
  assert.equal(read.mock.callCount(), 0);
  open.mock.resetCalls();
  assert.equal((await shell.exec(": 3<input 3<input", { limits: { maxInputBytes: 7 } })).exitCode, 0);
  assert.equal(open.mock.callCount(), 2);
  assert.equal(read.mock.callCount(), 0);
});

test("native input acquisition survives nested execution and filesystem overrides", async t => {
  const { shell, fs } = fixture(t, { maxInputBytes: 8 });
  const override = createMemoryFuseFileSystem();
  await writeFuseFile(override, "/input", new Uint8Array(8));
  const open = t.mock.method(override, "open");
  const read = t.mock.method(override, "read");
  for (const source of [": 3<input", "(: 3<input)", "f() { : 3<input; }; f", "bash -c ': 3<input'", "eval ': 3<input'", ": 3<input | :"]) {
    open.mock.resetCalls();
    const result = await shell.exec(source, { fs: override });
    assert.equal(result.exitCode, 0, `${source}: ${result.stderr}`);
    assert.equal(open.mock.callCount(), 1, source);
    assert.equal(read.mock.callCount(), 0, source);
  }
  await assert.rejects(statFusePath(fs, "/input"), { code: "ENOENT" });
  assert.equal((await shell.exec(": 3<input", { fs: override, limits: { maxInputBytes: 7 } })).exitCode, 0);
});

test("mounted and direct native inputs stay lazy", async t => {
  const { shell } = fixture(t);
  const backing = createMemoryFuseFileSystem();
  await writeFuseFile(backing, "/input", new Uint8Array(8));
  const open = t.mock.method(backing, "open");
  const read = t.mock.method(backing, "read");
  const mounted = createMountFuseFileSystem([{path:'/',core:createMemoryFuseFileSystem(),readOnly:false},{path:"/data",core:backing,readOnly:false}]);
  assert.equal((await shell.exec(": 3</data/input", { fs: mounted })).exitCode, 0);
  assert.equal(open.mock.callCount(), 1);
  assert.equal(read.mock.callCount(), 0);
  assert.equal((await shell.exec(": 3<input", { fs: backing })).exitCode, 0);
  assert.equal(open.mock.callCount(), 2);
  assert.equal((await shell.exec("read -r value </dev/null", { fs: backing })).exitCode, 1);
  assert.equal(read.mock.callCount(), 0);
});

test("input acquisition observes native seekability changes within one execution", async t => {
  const { shell, fs, commands } = fixture(t);
  await writeFuseFile(fs, "/input", new Uint8Array(8));
  const read = t.mock.method(fs, "read");
  const fileInfo = fs.fileInfo!;
  const seekable: boolean[] = [];
  commands.register({ name: "inspect-reader", execute(context) {
    seekable.push(typeof context.stdinInput?.seek === "function");
    return { exitCode: 0 };
  } });
  commands.register({ name: "disable-seek", execute() {
    fs.fileInfo = async () => ({ seekable: false });
    return { exitCode: 0 };
  } });
  commands.register({ name: "restore-seek", execute() {
    fs.fileInfo = fileInfo;
    return { exitCode: 0 };
  } });
  const result = await shell.exec("inspect-reader <input; disable-seek; inspect-reader <input; restore-seek; inspect-reader <input");
  assert.equal(result.exitCode, 0, result.stderr);
  assert.deepEqual(seekable, [true, false, true]);
  assert.equal(read.mock.callCount(), 0);
});

for (const reason of [null, false, 0, "", new Error("cancel")]) {
  test(`caller and local invocation cancellation precede redirect admission: ${String(reason)}`, async t => {
    const { shell, commands } = fixture(t, { maxRedirects: 0 });
    const controller = new AbortController(); controller.abort(reason);
    await assert.rejects(shell.exec(": 3<&0", { signal: controller.signal }), error => error === reason);
    commands.register({ name: "localcheck", async execute(context) {
      assert.ok(context.invoke);
      await assert.rejects(context.invoke("eval", [": 3<&0"], { signal: controller.signal }), error => error === reason);
      return { exitCode: 0 };
    } });
    assert.equal((await shell.exec("localcheck")).exitCode, 0);
    assert.equal((await shell.exec(":")).exitCode, 0);
  });
}
