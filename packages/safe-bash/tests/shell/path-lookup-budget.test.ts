import { mkdirFusePath, removeFusePath, setattrFusePath, statFusePath, symlinkFusePath, writeFuseFile } from "@poe-code/safe-fs/runtime-core";



import assert from "node:assert/strict";
import { test, type TestContext } from "node:test";
import { CommandRegistry, FsError } from "../../src/contracts/index.js";
import { createWhichCommand } from "../../src/commands/which/index.js";
import { basicCommands } from "../../src/commands/basic.js";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { Shell, ShellLimitError } from "../../src/shell/index.js";
import { resolveLimits } from "../../src/shell/runtime.js";
import { cloudflareWorkerLimits } from "../../src/shell/worker-limits.js";
import { PathLookup } from "../../src/shell/path-lookup.js";
import { InvocationScope } from "../../src/shell/cleanup.js";

function fixture(context: TestContext, path = "/first:/second") {
  const fs = createMemoryFuseFileSystem();
  const commands = new CommandRegistry();
  const shell = new Shell({ fs: fs, commands, env: { PATH: path } });
  context.after(() => shell.dispose());
  return { fs, commands, shell };
}

const script = new TextEncoder().encode(":");
const limitIs = (name: string) => (error: unknown): boolean => error instanceof ShellLimitError && error.limit === name;

function deferred() {
  let resolve!: () => void;
  const promise = new Promise<void>(done => { resolve = done; });
  return { promise, resolve };
}

test("explicit PATH quota consults at most 64 of 9000 nonexistent directories", async context => {
  const fs = createMemoryFuseFileSystem();
  const stat = context.mock.method(fs, "lookup");
  const shell = new Shell({ fs: fs, commands: new CommandRegistry(), env: {
    PATH: Array.from({ length: 9000 }, (_, index) => `/missing${index}`).join(":"),
  } });
  context.after(() => shell.dispose());
  try {
    await assert.rejects(shell.exec("missing", { limits: { maxPathComponents: 64 } }), error => error instanceof ShellLimitError && error.limit === "maxPathComponents");
  } finally {
    assert.equal(stat.mock.callCount(), 64);
  }
});

test("PATH lookup caches negative candidates within one exec", async context => {
  const fs = createMemoryFuseFileSystem();
  const stat = context.mock.method(fs, "lookup");
  const shell = new Shell({ fs: fs, commands: new CommandRegistry(), env: { PATH: "/absent:/also-absent" } });
  context.after(() => shell.dispose());
  assert.equal((await shell.exec("command -v missing; command -v missing")).exitCode, 1);
  assert.equal(stat.mock.callCount(), 2);
});

for (const batched of [false, true]) test(`PATH misses retain reuse across a 272-candidate ${batched ? "batch" : "scan"}`, async context => {
  const { fs, shell } = fixture(context, Array.from({ length: 17 }, (_, index) => `/d${index}`).join(":"));
  const lookup = context.mock.method(fs, "lookup");
  const names = Array.from({ length: 16 }, (_, index) => `missing${index}`);
  const probe = batched ? `command -v ${names.join(" ")}` : names.map(name => `command -v ${name}`).join("; ");
  const result = await shell.exec(`for ((i=0;i<40;i++)); do ${probe}; done`);
  assert.equal(result.exitCode, 1);
  assert.equal(result.stdout, "");
  assert.equal(result.stderr, "");
  assert.ok(lookup.mock.callCount() <= 1000, `${lookup.mock.callCount()} backend lookups for 40 rounds`);
  context.diagnostic(`${lookup.mock.callCount()} backend lookups for 40 rounds`);
});

test("a saturated batch miss cache observes filesystem mutation", async context => {
  const { fs, commands, shell } = fixture(context, Array.from({ length: 17 }, (_, index) => `/d${index}`).join(":"));
  commands.register({ name: "create", async execute() {
    await mkdirFusePath(fs, "/d0");
    await writeFuseFile(fs, "/d0/missing0", script, { mode: 0o755 });
    return { exitCode: 0 };
  } });
  const names = Array.from({ length: 16 }, (_, index) => `missing${index}`).join(" ");
  const result = await shell.exec(`command -v ${names}; create; command -v missing0 missing1`);
  assert.equal(result.exitCode, 0);
  assert.equal(result.stdout, "/d0/missing0\n");
  assert.equal(result.stderr, "");
});

test("PATH lookup caches positive metadata but rechecks executable access", async context => {
  const fs = createMemoryFuseFileSystem();
  await mkdirFusePath(fs, "/bin");
  await writeFuseFile(fs, "/bin/tool", new TextEncoder().encode(":"), { mode: 0o755 });
  const stat = context.mock.method(fs, "lookup");
  const access = context.mock.method(fs, "access");
  const shell = new Shell({ fs: fs, commands: new CommandRegistry(), env: { PATH: "/bin" } });
  context.after(() => shell.dispose());
  assert.equal((await shell.exec("command -v tool; command -v tool")).stdout, "/bin/tool\n/bin/tool\n");
  assert.equal(stat.mock.callCount(), 6, "one metadata walk and two access walks traverse both components");
  assert.equal(access.mock.calls.filter(call => call.arguments[0] !== fs.root).length, 2);
});

test("PATH component defaults, overrides and expansion admission stay independent", async context => {
  assert.equal(resolveLimits().maxPathComponents, Infinity);
  assert.equal(resolveLimits({ maxPathComponents: Infinity }).maxPathComponents, Infinity);
  assert.equal(cloudflareWorkerLimits.maxPathComponents, 64);
  assert.equal(resolveLimits().maxFileSystemOperations, Infinity);
  for (const maximum of [-1, 0.5, NaN]) assert.throws(() => resolveLimits({ maxPathComponents: maximum }), RangeError);
  const { fs, shell } = fixture(context, "/first:/second:/third");
  const stat = context.mock.method(fs, "lookup");
  await assert.rejects(shell.exec("missing", { limits: { maxExpansionFields: 2 } }), limitIs("maxExpansionFields"));
  assert.equal(stat.mock.callCount(), 0);
  await assert.rejects(shell.exec("missing", { limits: { maxPathComponents: 0 } }), limitIs("maxPathComponents"));
  assert.equal(stat.mock.callCount(), 0);
  await assert.rejects(shell.exec("missing", { limits: { maxPathComponents: 2 } }), limitIs("maxPathComponents"));
  assert.equal(stat.mock.callCount(), 2);
});

test("PATH cap counts consulted components, not unused trailing directories", async context => {
  const { fs, shell } = fixture(context, Array.from({ length: 9000 }, (_, index) => `/dir${index}`).join(":"));
  await mkdirFusePath(fs, "/dir0");
  await writeFuseFile(fs, "/dir0/tool", script, { mode: 0o755 });
  const stat = context.mock.method(fs, "lookup");
  assert.equal((await shell.exec("command -v tool")).stdout, "/dir0/tool\n");
  assert.equal(stat.mock.callCount(), 4);
  await assert.rejects(shell.exec("type -ap tool", { limits: { maxPathComponents: 64 } }), limitIs("maxPathComponents"));
  assert.equal(stat.mock.callCount(), 71);
  assert.equal((await shell.exec("command -v /dir0/tool", { limits: { maxPathComponents: 0 } })).exitCode, 0);
});

test("PATH search and pathname component quotas are independent", async context => {
  assert.equal(resolveLimits().maxPathnameComponents, Infinity);
  assert.equal(resolveLimits({ maxPathnameComponents: Infinity }).maxPathnameComponents, Infinity);
  assert.equal(cloudflareWorkerLimits.maxPathnameComponents, 64);
  for (const maximum of [-1, 0.5, NaN]) assert.throws(() => resolveLimits({ maxPathnameComponents: maximum }), RangeError);
  const { fs, shell } = fixture(context, "/nested/bin:/unused");
  await mkdirFusePath(fs, "/nested/bin", { recursive: true });
  await writeFuseFile(fs, "/nested/bin/tool", script, { mode: 0o755 });
  const result = await shell.exec("command -v tool", { limits: { maxPathComponents: 1, maxPathnameComponents: 3 } });
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stdout, "/nested/bin/tool\n");
  await assert.rejects(shell.exec("source missing", { limits: { maxPathComponents: 1, maxPathnameComponents: 3 } }), limitIs("maxPathComponents"));
});

for (const [source, target, rejectedStatus] of [
  ["command -v /nested/tool", "/nested/tool", 126],
  ["probe", "/nested/tool", 1],
  [": > /nested/output", "/nested/output", 1],
] as const) test(`pathname quota bounds filesystem admission independently of PATH: ${source}`, async context => {
  const { fs, commands, shell } = fixture(context);
  await mkdirFusePath(fs, "/nested");
  await writeFuseFile(fs, "/nested/tool", script, { mode: 0o755 });
  commands.register({ name: "probe", async execute({ fs }) { await statFusePath(fs, "/nested/tool"); return { exitCode: 0 }; } });
  const stat = context.mock.method(fs, "lookup");
  const open = context.mock.method(fs, "open");
  const rejected = await shell.exec(source, { limits: { maxPathComponents: 8, maxPathnameComponents: 1 } });
  assert.equal(rejected.exitCode, rejectedStatus);
  assert.match(rejected.stderr, /name too long/i);
  assert.equal(stat.mock.calls.filter(call => new TextDecoder().decode(call.arguments[1] as Uint8Array) === target.split("/").at(-1)).length, 0);
  assert.equal(open.mock.callCount(), 0);
  const admitted = await shell.exec(source, { limits: { maxPathComponents: 0, maxPathnameComponents: 2 } });
  assert.equal(admitted.exitCode, 0, admitted.stderr);
});

test("default and reused filesystem scopes admit more than 256 path components", async context => {
  const fs = createMemoryFuseFileSystem();
  const core = fs;
  const root = await core.getattr(core.root);
  const stat = context.mock.method(core, "lookup", async () => ({ ino: core.root, attr: root }));
  context.mock.method(core, "forget", async () => {});
  const shell = new Shell({ fs: fs, deviceView: "provided" });
  context.after(() => shell.dispose());
  shell.register({ name: "probe", async execute({ fs, args }) { await statFusePath(fs, args[0]!); return { exitCode: 0 }; } });
  const pathname = "/" + Array(300).fill("d").join("/");
  for (let attempt = 0; attempt < 2; attempt++) {
    const result = await shell.exec(`probe ${pathname}`);
    assert.equal(result.exitCode, 0, result.stderr);
  }
  assert.equal(stat.mock.callCount(), 600);
});

test("Worker pathname quota enforces configured boundaries and permits explicit overrides", async context => {
  const fs = createMemoryFuseFileSystem();
  const core = fs;
  const root = await core.getattr(core.root);
  const stat = context.mock.method(core, "lookup", async () => ({ ino: core.root, attr: root }));
  context.mock.method(core, "forget", async () => {});
  const shell = new Shell({ fs: fs, deviceView: "provided", limits: cloudflareWorkerLimits });
  context.after(() => shell.dispose());
  shell.register({ name: "probe", async execute({ fs, args }) { await statFusePath(fs, args[0]!); return { exitCode: 0 }; } });
  const path = (components: number) => `/${Array.from({ length: components }, () => "d").join("/")}`;
  const admitted = await shell.exec(`probe ${path(64)}`, { limits: { maxPathComponents: 0 } });
  assert.equal(admitted.exitCode, 0, admitted.stderr);
  assert.equal(stat.mock.callCount(), 64);
  for (const [components, maximum] of [[65, 64], [2049, 2048]] as const) {
    const rejected = await shell.exec(`probe ${path(components)}`, { limits: { maxPathnameComponents: maximum } });
    assert.equal(rejected.exitCode, 1);
    assert.match(rejected.stderr, /name too long/i);
    assert.equal(stat.mock.callCount(), 64, "oversized paths must not reach the backend");
  }
  const expanded = await shell.exec(`probe ${path(2049)}`, { limits: { maxPathnameComponents: 4096 } });
  assert.equal(expanded.exitCode, 0, expanded.stderr);
  assert.equal(stat.mock.callCount(), 2113);
});

test("PATH lookup and cached executable access share the filesystem operation budget", async context => {
  const { fs, commands, shell } = fixture(context);
  commands.register({ name: "probe", async execute({ fs }) { await statFusePath(fs, "/"); return { exitCode: 0 }; } });
  await mkdirFusePath(fs, "/first");
  await writeFuseFile(fs, "/first/tool", script, { mode: 0o755 });
  for (const source of ["missing", "command -v missing; probe", "command -v tool; command -v tool"]) {
    for (const maximum of [0, 1, 2]) {
      await assert.rejects(shell.exec(source, { limits: { maxFileSystemOperations: maximum } }), limitIs("maxFileSystemOperations"));
    }
  }
  const admitted = await shell.exec("command -v tool; command -v tool", { limits: { maxFileSystemOperations: 64 } });
  assert.equal(admitted.stdout, "/first/tool\n/first/tool\n");
  assert.equal(admitted.exitCode, 0, admitted.stderr);
});

test("PATH cache is reset for every exec and filesystem override", async context => {
  const { fs, shell } = fixture(context, "/");
  assert.equal((await shell.exec("command -v tool")).exitCode, 1);
  await writeFuseFile(fs, "/tool", script, { mode: 0o755 });
  assert.equal((await shell.exec("command -v tool")).exitCode, 0);
  assert.equal((await shell.exec("command -v tool", { fs: (createMemoryFuseFileSystem()) })).exitCode, 1);
  await removeFusePath(fs, "/tool");
  assert.equal((await shell.exec("command -v tool")).exitCode, 1);
});

for (const path of ["bin", "", ":bin"]) test(`PATH cache keys resolve cwd for ${JSON.stringify(path)}`, async context => {
  const { fs, shell } = fixture(context, path);
  await mkdirFusePath(fs, "/left/bin", { recursive: true });
  await mkdirFusePath(fs, "/right/bin", { recursive: true });
  await writeFuseFile(fs, path === "bin" ? "/left/bin/tool" : "/left/tool", script, { mode: 0o755 });
  const result = await shell.exec("cd /left; command -v tool; cd /right; command -v tool; cd /left; command -v tool");
  const target = path === "bin" ? "bin/tool" : "./tool";
  assert.equal(result.stdout, `${target}\n${target}\n`);
  assert.equal(result.exitCode, 0);
});

for (const invocation of ["create", "result=$(create)", "(create)", "sh -c create"]) test(`PATH miss invalidates after opaque mutation in ${invocation}`, async context => {
  const { fs, commands, shell } = fixture(context, "/");
  commands.register({ name: "create", async execute() { await writeFuseFile(fs, "/tool", script, { mode: 0o755 }); return { exitCode: 0 }; } });
  const result = await shell.exec(`command -v tool; ${invocation}; command -v tool`);
  assert.equal(result.stdout, "/tool\n");
  assert.equal(result.exitCode, 0);
});

for (const mutation of ["remove", "directory", "chmod", "replace-link"]) test(`PATH positive cache invalidates on ${mutation}`, async context => {
  const { fs, commands, shell } = fixture(context);
  await mkdirFusePath(fs, "/first");
  await mkdirFusePath(fs, "/second");
  await writeFuseFile(fs, "/first/tool", script, { mode: 0o755 });
  await writeFuseFile(fs, "/second/tool", script, { mode: 0o755 });
  commands.register({ name: "mutate", async execute() {
    if (mutation === "chmod") await setattrFusePath(fs, "/first/tool", { mode: 0o644 });
    else {
      await removeFusePath(fs, "/first/tool");
      if (mutation === "directory") await mkdirFusePath(fs, "/first/tool");
      if (mutation === "replace-link") await symlinkFusePath(fs, "/missing", "/first/tool");
    }
    return { exitCode: 0 };
  } });
  assert.equal((await shell.exec("command -v tool; mutate; command -v tool")).stdout, "/first/tool\n/second/tool\n");
});

test("PATH invalidation restores earlier candidates and observes shell redirection writes", async context => {
  const { fs, commands, shell } = fixture(context);
  await mkdirFusePath(fs, "/first");
  await mkdirFusePath(fs, "/second");
  await writeFuseFile(fs, "/second/tool", script, { mode: 0o755 });
  commands.register({ name: "create", async execute() { await writeFuseFile(fs, "/first/tool", script, { mode: 0o755 }); return { exitCode: 0 }; } });
  assert.equal((await shell.exec("command -v tool; create; command -v tool")).stdout, "/second/tool\n/first/tool\n");
  const result = await shell.exec("command -v fresh; : > /first/fresh; source fresh");
  assert.equal(result.exitCode, 0, result.stderr);
});

for (const output of [": > /created", "true > /created", "echo ready > /created", "printf %s ready > /created", "target=/created; echo ready > \"$target\""]) test(`PATH caching resumes after shell output finalization: ${output}`, async context => {
  const { fs, commands, shell } = fixture(context, "/");
  for (const command of basicCommands()) commands.register(command);
  const stat = context.mock.method(fs, "lookup");
  assert.equal((await shell.exec(`command -v missing; ${output}; command -v missing; command -v missing`)).exitCode, 1);
  assert.equal((await statFusePath(fs, "/created")).type, "file");
  assert.equal(stat.mock.calls.filter(call => new TextDecoder().decode(call.arguments[1]) === "missing").length, 2);
});

test("PATH cache is disabled throughout middleware mutation", async context => {
  const { fs, shell } = fixture(context, "/");
  let calls = 0;
  shell.use(async (_context, next) => {
    if (++calls === 2) await writeFuseFile(fs, "/tool", script, { mode: 0o755 });
    return next();
  });
  assert.equal((await shell.exec("command -v tool; command -v tool")).stdout, "/tool\n");
});

test("PATH source search shares bounded metadata but always checks read access", async context => {
  const { fs, shell } = fixture(context);
  await mkdirFusePath(fs, "/second");
  await writeFuseFile(fs, "/second/file", script);
  const access = context.mock.method(fs, "access");
  assert.equal((await shell.exec("source file; source file")).exitCode, 0);
  assert.equal(access.mock.calls.filter(call => call.arguments[1] === 4).length, 2);
  await assert.rejects(shell.exec("source missing", { limits: { maxPathComponents: 1 } }), limitIs("maxPathComponents"));
  await assert.rejects(shell.exec("source missing", { limits: { maxFileSystemOperations: 1 } }), limitIs("maxFileSystemOperations"));
});

test("PATH source and executable permission probes are not interchangeable", async context => {
  const { fs, shell } = fixture(context, "/");
  await writeFuseFile(fs, "/file", script, { mode: 0o644 });
  assert.equal((await shell.exec("source file; type -ap file")).exitCode, 1);
  await setattrFusePath(fs, "/file", { mode: 0o111 });
  const result = await shell.exec("command -v file; source file");
  assert.equal(result.stdout, "/file\n");
  assert.equal(result.exitCode, 1);
});

test("PATH access denial is never cached and cannot be bypassed by a positive hit", async context => {
  const { fs, shell } = fixture(context, "/");
  await writeFuseFile(fs, "/tool", script, { mode: 0o755 });
  let calls = 0;
  context.mock.method(fs, "access", async (...[ino, mask]: Parameters<NonNullable<NonNullable<typeof fs>["access"]>>) => {
    if (mask !== 1 || ino === fs.root) return;
    if (++calls === 2) throw new FsError("EACCES", { path: "/tool" });
  }, {});
  const result = await shell.exec("type -ap tool; type -ap tool; type -ap tool");
  assert.equal(result.stdout, "/tool\n/tool\n");
  assert.equal(calls, 3);
});

test("PATH cancellation interrupts a pending probe and preserves errno-shaped reason", async context => {
  const { fs, shell } = fixture(context);
  const controller = new AbortController();
  const reason = new FsError("ENOENT", { path: "/cancel" });
  const stat = context.mock.method(fs, "lookup", async () => {
    controller.abort(reason);
    throw reason;
  });
  await assert.rejects(shell.exec("command -v missing", { signal: controller.signal }), error => error === reason);
  assert.equal(stat.mock.callCount(), 1);
});

test("PATH cache bounds entries and bytes without resetting the filesystem ledger", async context => {
  const { fs, shell } = fixture(context, "/");
  const stat = context.mock.method(fs, "lookup");
  const source = `${Array.from({ length: 257 }, (_, index) => `command -v missing${index}`).join("; ")}; command -v missing0; command -v missing256`;
  assert.equal((await shell.exec(source)).exitCode, 1);
  assert.equal(stat.mock.callCount(), 258);
  const lookup = new PathLookup();
  const signal = new AbortController().signal;
  const paths = Array.from({ length: 20 }, (_, index) => `${`/${"a".repeat(199)}`.repeat(20)}/${index}`);
  for (const path of paths) assert.equal(await lookup.isFile(fs, path, signal), false);
  await lookup.isFile(fs, paths[0]!, signal);
  assert.equal(stat.mock.callCount(), 278, "the first result remains cached at the byte limit");
  await lookup.isFile(fs, paths.at(-1)!, signal);
  assert.equal(stat.mock.callCount(), 279, "overflow paths remain uncached");
});

test("which retains its own component limit and shares the shell filesystem ledger", async context => {
  const { fs, commands, shell } = fixture(context);
  commands.register(createWhichCommand({ limits: { maxPathComponents: 4096 } }));
  const stat = context.mock.method(fs, "lookup");
  await assert.rejects(shell.exec("which missing", { limits: { maxFileSystemOperations: 0 } }), limitIs("maxFileSystemOperations"));
  assert.equal(stat.mock.callCount(), 0);
  await assert.rejects(shell.exec("which missing", { limits: { maxFileSystemOperations: 1 } }), limitIs("maxFileSystemOperations"));
  assert.equal(stat.mock.callCount(), 1);
  assert.equal(new TextDecoder().decode(stat.mock.calls[0]!.arguments[1]), "first");
  const result = await shell.exec("which missing", { env: { PATH: Array.from({ length: 9000 }, () => "/x").join(":") } });
  assert.notEqual(result.exitCode, 0);
  assert.match(result.stderr, /maxPathComponents/u);
  assert.equal(stat.mock.callCount(), 1);
});

test("PATH cache is suspended across concurrent opaque pipeline invocations", async context => {
  const { fs, commands, shell } = fixture(context, "/");
  const missed = deferred();
  const created = deferred();
  commands.register({ name: "observe", async execute(context) {
    assert.equal((await context.invoke!("command", ["-v", "tool"])).exitCode, 1);
    missed.resolve();
    await created.promise;
    return context.invoke!("command", ["-v", "tool"]);
  } });
  commands.register({ name: "create", async execute() {
    await missed.promise;
    await writeFuseFile(fs, "/tool", script, { mode: 0o755 });
    created.resolve();
    return { exitCode: 0 };
  } });
  const result = await shell.exec("create | observe");
  assert.equal(result.stdout, "/tool\n");
  assert.equal(result.exitCode, 0);
});

test("PATH cache does not publish an older probe across a mutation generation", async context => {
  const fs = createMemoryFuseFileSystem();
  const lookup = new PathLookup();
  const signal = new AbortController().signal;
  const probed = deferred();
  const finish = deferred();
  const stat = fs.lookup;
  let first = true;
  context.mock.method(fs, "lookup", async (...args: Parameters<typeof stat>) => {
    if (!first) return stat(...args);
    first = false;
    try { return await stat(...args); }
    catch (error) { probed.resolve(); await finish.promise; throw error; }
  });
  const pending = lookup.isFile(fs, "/tool", signal);
  await probed.promise;
  const resume = lookup.suspend();
  await writeFuseFile(fs, "/tool", script);
  resume();
  finish.resolve();
  assert.equal(await pending, false);
  assert.equal(await lookup.isFile(fs, "/tool", signal), true);
});

test("PATH cache remains suspended until all opaque cleanup finishes", async () => {
  const fs = createMemoryFuseFileSystem();
  const lookup = new PathLookup();
  const scope = new InvocationScope();
  const started = deferred();
  const finish = deferred();
  const signal = new AbortController().signal;
  lookup.suspendUntilClosed(scope);
  scope.register(async () => {
    started.resolve();
    await finish.promise;
    await writeFuseFile(fs, "/tool", script);
  });
  const closing = scope.close();
  await started.promise;
  assert.equal(await lookup.isFile(fs, "/tool", signal), false);
  finish.resolve();
  await closing;
  assert.equal(await lookup.isFile(fs, "/tool", signal), true);
});

for (const reason of [undefined, null, false, 0]) test(`PATH cleanup preserves ${String(reason)} failures without recursive close`, async context => {
  const fs = createMemoryFuseFileSystem();
  const lookup = new PathLookup();
  const failures: unknown[] = [];
  const scope = new InvocationScope(undefined, failures);
  const close = context.mock.method(scope, "close");
  const stat = context.mock.method(fs, "lookup");
  const signal = new AbortController().signal;
  lookup.suspendUntilClosed(scope);
  scope.register(() => { throw reason; });
  await scope.close();
  assert.deepEqual(failures, [reason]);
  assert.equal(close.mock.callCount(), 1);
  await lookup.isFile(fs, "/missing", signal);
  await lookup.isFile(fs, "/missing", signal);
  assert.equal(stat.mock.callCount(), 1);
});
