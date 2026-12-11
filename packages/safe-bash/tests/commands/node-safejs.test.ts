import { readFuseFile, mkdirFusePath, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import test from "node:test";
import { Budget, declareHostOperation, makeFsModule, run, type Snapshot } from "@poe-code/safe-js";
import { createNodeCommand, createNodeCommands, nodeCommands, NODE_PROFILE } from "../../src/commands/node/index.js";
import { standardCommands } from "../../src/commands/index.js";
import { createSafeJsCommands, safeJsCommands, type SafeJsRuntime } from "../../src/commands/safejs/index.js";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { Shell } from "../../src/shell/index.js";

const runtime: SafeJsRuntime<Budget> = {
  run, makeFsModule, declareHostOperation,
  createBudget: options => new Budget(options),
};

function quote(source: string): string {
  return "'" + source.replaceAll("'", "'\\''") + "'";
}

test("node and safeJs registration use the default QuickJS-NG adapter", async () => {
  for (const plugin of [nodeCommands(), safeJsCommands()]) {
    const shell = new Shell({ fs: (createMemoryFuseFileSystem()) }).use(plugin);
    try {
      const result = await shell.exec("node -p '1 + 2'");
      assert.equal(result.exitCode, 0, result.stderr);
      assert.equal(result.stdout, "3\n");
    } finally { await shell.dispose(); }
  }
});

test("default QuickJS-NG runtime preserves virtual filesystem effects", async () => {
  const fs = createMemoryFuseFileSystem();
  const shell = new Shell({ fs: fs }).use(nodeCommands());
  try {
    const result = await shell.exec("node -e " + quote(`const fs = require("node:fs"); fs.writeFileSync("/answer", "42"); console.log(fs.readFileSync("/answer", "utf8"));`));
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stdout, "42\n");
    assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/answer")), "42");
  } finally { await shell.dispose(); }
});

test("builtin require followed by a guest error does not fail snapshot serialization", async context => {
  const errors: unknown[][] = [];
  const replayErrors: unknown[] = [];
  context.mock.method(console, "error", (...args: unknown[]) => { errors.push(args); });
  context.mock.method(console, "warn", (...args: unknown[]) => { errors.push(args); });
  const shell = new Shell({ fs: (createMemoryFuseFileSystem()) }).use(nodeCommands({ runtime: {
    ...runtime,
    run(source, options) {
      return run(source, { ...options, snapshotBackend: {
        async read() { return undefined; },
        async write(snapshot: Snapshot) { replayErrors.push(Reflect.get(snapshot, "replayError")); },
        async remove() {},
      } });
    },
  } }));
  try {
    for (const name of ["fs", "node:fs", "fs/promises", "node:fs/promises", "path", "node:path"]) {
      const result = await shell.exec("node -e " + quote(`require(${JSON.stringify(name)}); throw new Error("boom");`));
      assert.equal(result.exitCode, 1);
      assert.equal(result.stderr, "node: boom\n");
    }
    assert.deepEqual(errors, []);
    assert.deepEqual(replayErrors, Array(6).fill(undefined));
  } finally { await shell.dispose(); }
});

test("node synchronous filesystem methods complete virtual effects before returning", async () => {
  const fs = createMemoryFuseFileSystem();
  const shell = new Shell({ fs: fs }).use(nodeCommands({ runtime }));
  try {
    const result = await shell.exec("node -e " + quote(`
      const fs = require("node:fs");
      fs.mkdirSync("/work");
      fs.writeFileSync("/work/a", "é");
      fs.appendFileSync("/work/a", "!");
      fs.copyFileSync("/work/a", "/work/b");
      fs.renameSync("/work/b", "/work/c");
      console.log(fs.readFileSync("/work/c", "utf8"));
      console.log(fs.existsSync("/work/c"), fs.existsSync("/missing"));
      console.log(fs.statSync("/work/c").size, fs.lstatSync("/work/c").size);
      console.log(fs.readdirSync("/work").sort().join(","));
      fs.unlinkSync("/work/c");
      fs.rmSync("/work", { recursive: true });
      console.log(fs.existsSync("/work"));
    `));
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stdout, "é!\ntrue false\n3 3\na,c\nfalse\n");
  } finally { await shell.dispose(); }
});

for (const flag of ["--input-type=commonjs", "--input-type commonjs"]) {
  for (const selector of ["--eval", "--print", "stdin"]) {
    test(`node ${flag} runs ${selector} with CommonJS bindings`, async () => {
      const source = selector === "--print" ? "module.exports === exports"
        : 'console.log(3); console.log(module.exports === exports, this === exports); exports.n = 4; console.log(module.exports.n); console.log(__filename, __dirname); console.log(require("path").basename("/work/file"));';
      const args = [...flag.split(" "), ...(selector === "stdin" ? ["-"] : [selector, source])];
      const native = spawnSync(process.execPath, args, { input: source, encoding: "utf8" });
      assert.equal(native.status, 0, native.stderr);
      const shell = new Shell({ fs: (createMemoryFuseFileSystem()) }).use(nodeCommands({ runtime }));
      try {
        const result = await shell.exec("node " + args.map(quote).join(" "), { stdin: source });
        assert.equal(result.exitCode, native.status, result.stderr);
        assert.equal(result.stdout, native.stdout);
        assert.equal(result.stderr, native.stderr);
      } finally { await shell.dispose(); }
    });
  }
}

test("node CommonJS mode rejects module syntax before executing statements", async () => {
  const shell = new Shell({ fs: (createMemoryFuseFileSystem()) }).use(nodeCommands({ runtime }));
  try {
    for (const source of ['console.log("effect"); await Promise.resolve();', 'console.log("effect"); import fs from "fs";', 'console.log("effect"); export const n = 3;']) {
      const native = spawnSync(process.execPath, ["--input-type=commonjs", "-e", source], { encoding: "utf8" });
      assert.equal(native.status, 1);
      const result = await shell.exec("node --input-type=commonjs -e " + quote(source));
      assert.notEqual(result.exitCode, 0);
      assert.equal(result.stdout, native.stdout);
    }
  } finally { await shell.dispose(); }
});

test("node CommonJS mode shares VFS require, timers, argv and exit status", async () => {
  const fs = createMemoryFuseFileSystem();
  await mkdirFusePath(fs, "/work");
  await writeFuseFile(fs, "/work/data.json", Buffer.from('{"n":3}'));
  const shell = new Shell({ fs: fs, cwd: "/work" }).use(nodeCommands({ runtime }));
  try {
    const result = await shell.exec("node --input-type=commonjs -e " + quote(`
      const data = require("./data.json");
      module.exports = data;
      console.log(module.exports.n, exports === module.exports);
      console.log(require("fs").readFileSync("data.json", "utf8"));
      console.log(process.argv.slice(1).join("|"));
      setTimeout(() => { console.log("done"); process.exitCode = 7; }, 1);
    `) + " -- 'two words' --flag");
    assert.equal(result.exitCode, 7, result.stderr);
    assert.equal(result.stdout, '3 false\n{"n":3}\ntwo words|--flag\ndone\n');
    assert.equal(result.stderr, "");
    assert.equal((await shell.exec("node --input-type=commonjs -p 'Object.keys(exports).length'")).stdout, "0\n");
    const denied = await shell.exec("node --input-type=commonjs -e 'require(\"node:child_process\")'");
    assert.equal(denied.exitCode, 1);
  } finally { await shell.dispose(); }
});

test("node CommonJS evaluation retains source, output and execution budgets", async () => {
  for (const [limits, source] of [
    [{ maxSourceBytes: 2 }, 'console.log(3)'],
    [{ maxOutputBytes: 2 }, 'console.log(123)'],
    [{ maxSteps: 1000 }, 'while (true) {}'],
  ] as const) {
    const shell = new Shell({ fs: (createMemoryFuseFileSystem()) }).use(nodeCommands({ runtime, limits }));
    try {
      const result = await shell.exec("node --input-type=commonjs -e " + quote(source));
      assert.equal(result.exitCode, 124, result.stderr);
    } finally { await shell.dispose(); }
  }
});

test("node runs ordinary timeout callbacks before completing", async () => {
  const shell = new Shell({ fs: (createMemoryFuseFileSystem()) }).use(nodeCommands({ runtime }));
  try {
    const result = await shell.exec(`node -e 'setTimeout(()=>console.log("done"),1)' a b`);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stdout, "done\n");
    assert.equal(result.stderr, "");
  } finally { await shell.dispose(); }
});

test("node timers run during top-level awaits, preserve arguments, and support cancellation", async () => {
  const shell = new Shell({ fs: (createMemoryFuseFileSystem()) }).use(nodeCommands({ runtime }));
  try {
    const result = await shell.exec("node -e " + quote(`
      const cancelled = setTimeout(() => console.log("cancelled"), 1000);
      clearTimeout(cancelled);
      clearTimeout(undefined);
      const value = {};
      setTimeout(arg => {
        console.log(arg === value);
        setTimeout(() => { console.log("nested"); process.exitCode = 7; }, 1);
      }, 1, value);
      await new Promise(resolve => setTimeout(resolve, 1));
      console.log("awaited");
    `));
    assert.equal(result.exitCode, 7, result.stderr);
    // The first callback can run before the interpreter registers the awaited
    // timer, so its nested timer may complete before or after that await.
    assert.ok(["true\nawaited\nnested\n", "true\nnested\nawaited\n"].includes(result.stdout), result.stdout);
    assert.equal(result.stderr, "");
    assert.equal((await shell.exec("node -e 'console.log(process.exitCode)'")).stdout, "0\n");
  } finally { await shell.dispose(); }
});

test("node bounds timer admission and waiting", async () => {
  for (const [limits, source] of [
    [{ timeoutMs: 30 }, 'setTimeout(() => console.log("late"), 1000)'],
    [{ arrayLength: 1 }, 'setTimeout(() => {}, 1000); try { setTimeout(() => {}, 1000); } catch (error) {}'],
  ] as const) {
    const shell = new Shell({ fs: (createMemoryFuseFileSystem()) }).use(nodeCommands({ runtime, limits }));
    try {
      const result = await shell.exec("node -e " + quote(source));
      assert.equal(result.exitCode, 124, result.stderr);
      assert.equal(result.stdout, "");
    } finally { await shell.dispose(); }
  }
});

test("node cancels pending timers with the caller's original reason", async () => {
  const controller = new AbortController();
  const reason = new Error("cancel timer");
  const shell = new Shell({ fs: (createMemoryFuseFileSystem()) }).use(nodeCommands({ runtime: {
    ...runtime,
    run(source, options) {
      const timers = options.bindings!.__safeBashTimers as Record<string, unknown>;
      const schedule = timers.schedule as (...args: unknown[]) => unknown;
      timers.schedule = declareHostOperation((...args: unknown[]) => {
        const id = schedule(...args);
        controller.abort(reason);
        return id;
      }, "read-side-effect");
      return run(source, options);
    },
  } }));
  try {
    await assert.rejects(shell.exec(`node -e 'setTimeout(()=>console.log("late"),1000)'`, { signal: controller.signal }), error => error === reason);
  } finally { await shell.dispose(); }
});

test("node reports callback failures and bounds callback work and output", async () => {
  for (const [limits, source, status] of [
    [{}, 'setTimeout(() => { throw new Error("timer failure"); }, 1); setTimeout(() => console.log("late"), 1000)', 1],
    [{ maxOutputBytes: 2 }, 'setTimeout(() => console.log("large"), 1)', 124],
    [{ maxSteps: 1000 }, 'setTimeout(() => { while (true) {} }, 1)', 124],
  ] as const) {
    const shell = new Shell({ fs: (createMemoryFuseFileSystem()) }).use(nodeCommands({ runtime, limits }));
    try {
      const result = await shell.exec("node -e " + quote(source));
      assert.equal(result.exitCode, status, result.stderr);
      assert.equal(result.stdout, "");
    } finally { await shell.dispose(); }
  }
});

test("node normalizes timeout delays and validates callbacks", async () => {
  const shell = new Shell({ fs: (createMemoryFuseFileSystem()) }).use(nodeCommands({ runtime }));
  try {
    const result = await shell.exec("node -e " + quote(`
      for (const delay of [undefined, -1, NaN, Infinity, 2147483648, "1", 1.9]) {
        await new Promise(resolve => setTimeout(() => { console.log("tick"); resolve(); }, delay));
      }
      try { setTimeout("console.log(1)", 1); } catch (error) { console.log(error.name); }
    `));
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stdout, "tick\n".repeat(7) + "TypeError\n");
  } finally { await shell.dispose(); }
});

test("node accepts the injected public SafeJS runtime through every registration API", async () => {
  for (const register of [
    (shell: Shell) => shell.use(nodeCommands({ runtime })),
    (shell: Shell) => shell.register(createNodeCommand({ runtime })),
    (shell: Shell) => shell.register(createNodeCommands({ runtime })[0]!),
    (shell: Shell) => shell.use(safeJsCommands({ runtime })),
    (shell: Shell) => shell.register(createSafeJsCommands({ runtime })[0]!),
  ]) {
    const shell = register(new Shell({ fs: (createMemoryFuseFileSystem()) }));
    try {
      const result = await shell.exec(`node -e 'console.log("hello")'`);
      assert.equal(result.exitCode, 0, result.stderr);
      assert.equal(result.stdout, "hello\n");
      assert.equal(shell.commands.has("safejs"), false);
      assert.equal(shell.commands.has("js"), false);
      assert.equal((await shell.exec("safejs -e 'throw 1'")).exitCode, 127);
      const help = await shell.exec("node --help");
      assert.ok(help.stdout.startsWith("Usage: node "));
      assert.equal(help.stdout.includes("Usage: safejs"), false);
    } finally { await shell.dispose(); }
  }
});

test("node print evaluates expressions, including undefined and inline option operands", async () => {
  const shell = new Shell({ fs: (createMemoryFuseFileSystem()) }).use(nodeCommands({ runtime }));
  try {
    for (const [source, expected] of [
      ["node -p '1 + 2'", "3\n"],
      ["node --print='JSON.stringify({ok: true})'", '{"ok":true}\n'],
      ["node -p 'undefined'", "undefined\n"],
      ["node -p '1 + 2 // comment'", "3\n"],
      ["node -e'console.log(4)'", "4\n"],
    ]) {
      const result = await shell.exec(source!);
      assert.equal(result.exitCode, 0, result.stderr);
      assert.equal(result.stdout, expected);
    }
  } finally { await shell.dispose(); }
});

test("node runs virtual .js files with async fs, virtual process state and pipeline input", async () => {
  const fs = createMemoryFuseFileSystem();
  await mkdirFusePath(fs, "/work");
  await writeFuseFile(fs, "/work/main.js", Buffer.from([
    'import fs from "fs";',
    'const input = await process.stdin.readText();',
    'await fs.writeFile("output.txt", input + process.argv[2]);',
    'console.log(process.cwd(), process.env.KEY, process.argv[1]);',
    'await process.stdout.write(await fs.readFile("output.txt", "utf8"));',
    'await process.stderr.write("notice");',
    'process.exitCode = 7;',
  ].join("\n")));
  const shell = new Shell({ fs: fs, cwd: "/work", env: { KEY: "virtual" } })
    .use(standardCommands()).use(nodeCommands({ runtime }));
  try {
    const result = await shell.exec("printf 'input:' | node main.js 'literal arg'");
    assert.equal(result.exitCode, 7, result.stderr);
    assert.equal(result.stdout, "/work virtual /work/main.js\ninput:literal arg");
    assert.equal(result.stderr, "notice");
    assert.equal(Buffer.from(await readFuseFile(fs, "/work/output.txt")).toString(), "input:literal arg");
  } finally { await shell.dispose(); }
});

test("node consumes stdin source once and preserves Node argv shapes", async () => {
  const shell = new Shell({ fs: (createMemoryFuseFileSystem()) }).use(nodeCommands({ runtime }));
  try {
    for (const command of ["node", "node - extra"]) {
      const result = await shell.exec(command, { stdin: 'console.log(process.argv); console.log(await process.stdin.readText());' });
      assert.equal(result.exitCode, 0, result.stderr);
      assert.equal(result.stdout, JSON.stringify(["/virtual/bin/node", "-", ...(command === "node" ? [] : ["extra"])]) + "\n\n");
    }
    const result = await shell.exec("node -p 'process.argv' -- 'two words' --flag");
    assert.equal(result.stdout, '["/virtual/bin/node","two words","--flag"]\n');
  } finally { await shell.dispose(); }
});

test("node isolates process state and does not expose native require or process capabilities", async () => {
  const shell = new Shell({ fs: (createMemoryFuseFileSystem()), env: { KEY: "original" } }).use(nodeCommands({ runtime }));
  try {
    assert.equal((await shell.exec("node -e 'process.env.KEY = \"changed\"; process.exitCode = 3'")).exitCode, 3);
    const next = await shell.exec("node -p 'process.env.KEY'");
    assert.equal(next.stdout, "original\n");
    assert.equal(next.exitCode, 0);
    for (const source of ['require("node:child_process")', 'process.exit(0)', 'import fs from "child_process";']) {
      const result = await shell.exec("node -e " + quote(source));
      assert.equal(result.exitCode, 1, result.stderr);
      assert.ok(result.stderr.startsWith("node: "), result.stderr);
    }
  } finally { await shell.dispose(); }
});

test("node validates options without running the injected interpreter", async () => {
  const shell = new Shell({ fs: (createMemoryFuseFileSystem()) }).use(nodeCommands({ runtime: {
    ...runtime, run: async () => { assert.fail("invalid/help invocation must not run"); },
  } }));
  try {
    for (const command of ["node -e", "node -p", "node --inspect", "node --input-type=invalid -e '1'", "node --input-type", "node --input-type=commonjs script.js"]) {
      assert.equal((await shell.exec(command)).exitCode, 2, command);
    }
    const help = await shell.exec("node --help");
    assert.equal(help.exitCode, 0);
    assert.ok(help.stdout.startsWith("Usage: node "));
  } finally { await shell.dispose(); }
});

test("node applies source, output and interpreter limits", async () => {
  for (const [limits, command] of [
    [{ maxSourceBytes: 2 }, "node -e 'console.log(123)'"],
    [{ maxOutputBytes: 2 }, "node -p '123'"],
    [{ maxSteps: 30 }, "node -e 'while (true) {}'"],
  ] as const) {
    const shell = new Shell({ fs: (createMemoryFuseFileSystem()) }).use(nodeCommands({ runtime, limits }));
    try { assert.equal((await shell.exec(command)).exitCode, 124, command); }
    finally { await shell.dispose(); }
  }
});

test("node forwards cancellation to its runtime", async () => {
  const controller = new AbortController();
  const reason = new Error("cancel node");
  const shell = new Shell({ fs: (createMemoryFuseFileSystem()) }).use(nodeCommands({ runtime: {
    ...runtime,
    async run(_source, options) {
      controller.abort(reason);
      assert.equal(options.signal.aborted, true);
      return { ok: true };
    },
  } }));
  try { await assert.rejects(shell.exec("node -e '1'", { signal: controller.signal }), error => error === reason); }
  finally { await shell.dispose(); }
});

test("node is opt-in, has no safejs alias and requires deliberate replacement", async () => {
  const shell = new Shell({ fs: (createMemoryFuseFileSystem()) }).use(standardCommands());
  try {
    assert.equal((await shell.exec("node -p '1'")).exitCode, 127);
    shell.use(nodeCommands({ runtime }));
    await shell.exec("true");
    assert.throws(() => nodeCommands({ runtime }).setup({
      commands: shell.commands, use() { assert.fail("unexpected middleware"); },
      registerFileSystem() { assert.fail("unexpected filesystem"); },
    }));
    assert.throws(() => safeJsCommands({ runtime }).setup({
      commands: shell.commands, use() { assert.fail("unexpected middleware"); },
      registerFileSystem() { assert.fail("unexpected filesystem"); },
    }));
    shell.use(nodeCommands({ runtime, replace: true }));
    assert.equal((await shell.exec("node -p '2'")).stdout, "2\n");
    assert.equal((await shell.exec("safejs -e 'return 3;'")).exitCode, 127);
    assert.throws(() => nodeCommands({ runtime, provider: {} } as never));
    assert.throws(() => nodeCommands({ runtime, grants: {} } as never));
    assert.throws(() => nodeCommands({ runtime: undefined } as never));
  } finally { await shell.dispose(); }
});

test("node require exposes only the injected VFS modules", async () => {
  const fs = createMemoryFuseFileSystem();
  const shell = new Shell({ fs: fs }).use(nodeCommands({ runtime }));
  try {
    for (const name of ["fs/promises", "node:fs/promises"]) {
      const source = `const fs = require(${JSON.stringify(name)}); await fs.writeFile("/result", "virtual"); console.log(await fs.readFile("/result", "utf8"));`;
      const result = await shell.exec("node -e " + quote(source));
      assert.equal(result.exitCode, 0, result.stderr);
      assert.equal(result.stdout, "virtual\n");
    }
    for (const name of ["./local.js", "__proto__"]) {
      assert.equal((await shell.exec("node -e " + quote(`require(${JSON.stringify(name)})`))).exitCode, 1);
    }
  } finally { await shell.dispose(); }
});

test("node keeps the existing explicit provider path and waits for retirement", async () => {
  const events: string[] = [];
  const shell = new Shell({ fs: (createMemoryFuseFileSystem()) }).use(nodeCommands({ provider: {
    profile: NODE_PROFILE, identity: "inert-provider-contract",
    prepare(request) {
      events.push("prepare");
      assert.equal(request.source, "1");
      return {
        async start() {
          events.push("start");
          return { kind: "profileFailure", observation: { state: "unknown", fault: false, name: null, message: null, code: null } };
        },
        cancel() { events.push("cancel"); },
        async retire() { events.push("retire"); return { acquisition: "none", exitCode: null }; },
      };
    },
  } }));
  try {
    assert.equal((await shell.exec("node -e '1'")).exitCode, 2);
    assert.deepEqual(events, ["prepare", "start", "cancel", "retire"]);
  } finally { await shell.dispose(); }
});

test("node uses each supplied runtime and propagates syntax and runtime failures", async () => {
  for (const label of ["first", "second"]) {
    const shell = new Shell({ fs: (createMemoryFuseFileSystem()) }).use(nodeCommands({ runtime: {
      ...runtime,
      async run(source, options) {
        assert.ok(source.includes("console.log(1)"));
        assert.ok(options.bindings?.process);
        options.sink.log(label);
        return { ok: true };
      },
    } }));
    try { assert.equal((await shell.exec("node -e 'console.log(1)'")).stdout, label + "\n"); }
    finally { await shell.dispose(); }
  }
  const shell = new Shell({ fs: (createMemoryFuseFileSystem()) }).use(nodeCommands({ runtime }));
  try {
    assert.equal((await shell.exec("node -e 'const ='")).exitCode, 2);
    assert.equal((await shell.exec("node -e 'throw new Error(\"guest failure\")'")).exitCode, 1);
    assert.equal((await shell.exec("node missing.js")).exitCode, 1);
    assert.equal((await shell.exec("node -e 'process.exitCode = 256'")).exitCode, 1);
  } finally { await shell.dispose(); }
});

for (const [reason, exitCode] of [
  [new Error("private runtime failure"), 1], [undefined, 1], [null, 1], [false, 1], [0, 1], ["", 1],
  [Object.assign(new Error("private runtime metadata"), { name: "ParseError", code: "budgetExceeded" }), 124],
] as const) {
  test(`node keeps host setup failures opaque and reports their original identity: ${String(reason)}`, async () => {
    const internalErrors: unknown[] = [];
    const shell = new Shell({ fs: (createMemoryFuseFileSystem()), onInternalError(error) { internalErrors.push(error); } }).use(nodeCommands({ runtime: {
      ...runtime, createBudget() { throw reason; },
    } }));
    try {
      const result = await shell.exec("node -e '1'");
      assert.equal(result.exitCode, exitCode);
      assert.equal(result.stdout, "");
      assert.equal(result.stderr, "node: internal error\n");
      assert.equal(internalErrors.length, 1);
      assert.equal(internalErrors[0], reason);
    } finally { await shell.dispose(); }
  });
}

test("node keeps explicitly returned guest failures public", async () => {
  const internalErrors: unknown[] = [];
  const shell = new Shell({ fs: (createMemoryFuseFileSystem()), onInternalError(error) { internalErrors.push(error); } }).use(nodeCommands({ runtime: {
    ...runtime, async run() { return { ok: false, error: { name: "Error", message: "guest failure" } }; },
  } }));
  try {
    const result = await shell.exec("node -e '1'");
    assert.equal(result.exitCode, 1);
    assert.equal(result.stdout, "");
    assert.equal(result.stderr, "node: guest failure\n");
    assert.deepEqual(internalErrors, []);
  } finally { await shell.dispose(); }
});

for (const [source, exitCode, diagnostic] of [
  ["const =", 2, /^node: Unexpected token '=' at line \d+, column \d+\.\n$/u],
  ["while (true) {}", 124, /^node: internal error\n$/u],
  ['throw new Error("guest failure")', 1, /^node: guest failure\n$/u],
] as const) {
  test(`node preserves guest rejection diagnostics and limit status: ${source}`, async () => {
    const rejections: unknown[] = [];
    const internalErrors: unknown[] = [];
    const shell = new Shell({ fs: (createMemoryFuseFileSystem()), onInternalError(error) { internalErrors.push(error); } }).use(nodeCommands({
      runtime: { ...runtime, async run(...args) {
        try { return await run(...args); }
        catch (error) { rejections.push(error); throw error; }
      } },
      limits: exitCode === 124 ? { maxSteps: 100 } : {},
    }));
    try {
      const result = await shell.exec(`node -e ${quote(source)}`);
      assert.equal(result.exitCode, exitCode);
      assert.equal(result.stdout, "");
      assert.match(result.stderr, diagnostic);
      assert.equal(rejections.length, 1);
      if (exitCode === 124) {
        assert.equal(internalErrors.length, 1);
        assert.equal(internalErrors[0], rejections[0]);
      } else assert.deepEqual(internalErrors, []);
    } finally { await shell.dispose(); }
  });
}

for (const [name, code, exitCode] of [["ParseError", "", 2], ["ParseError", "budgetExceeded", 124]] as const) {
  test(`node classifies own rejection status fields without reading message: ${exitCode}`, async () => {
    let messageReads = 0;
    const reason = { name, code, get message() { messageReads += 1; throw new Error("private message getter"); } };
    const internalErrors: unknown[] = [];
    const shell = new Shell({ fs: (createMemoryFuseFileSystem()), onInternalError(error) { internalErrors.push(error); } }).use(nodeCommands({ runtime: {
      ...runtime, async run() { throw reason; },
    } }));
    try {
      const result = await shell.exec("node -e '1'");
      assert.equal(result.exitCode, exitCode);
      assert.equal(result.stdout, "");
      assert.equal(result.stderr, exitCode === 124 ? "node: internal error\n" : "node: SafeJS execution failed\n");
      assert.equal(messageReads, 0);
      if (exitCode === 124) {
        assert.equal(internalErrors.length, 1);
        assert.equal(internalErrors[0], reason);
      } else assert.deepEqual(internalErrors, []);
    } finally { await shell.dispose(); }
  });
}

test("node reports supplied SafeJS identity and completes only supported options", async () => {
  const shell = new Shell({ fs: (createMemoryFuseFileSystem()) }).use(nodeCommands({ runtime: { ...runtime,
    node: { version: "SafeJS test-runtime", options: { "--max-old-space-size": "value" } },
  } }));
  try {
    for (const flag of ["--version", "-v"]) {
      const result = await shell.exec(`node ${flag}`);
      assert.equal(result.exitCode, 0, result.stderr);
      assert.equal(result.stdout, "SafeJS test-runtime\n");
    }
    const result = await shell.exec("node --completion-bash");
    assert.equal(result.exitCode, 0, result.stderr);
    assert.ok(result.stdout.includes("complete -F _node_complete node"));
    assert.ok(result.stdout.includes("--max-old-space-size"));
    assert.ok(!result.stdout.includes("--permission"));
  } finally { await shell.dispose(); }
});

test("node loads virtual env files without replacing exports or changing parent env", async () => {
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/owned.env", Buffer.from('AUDIT=owned-public\nKEEP=file\nQUOTED="two\nlines"\nexport HASH=value # comment\n'));
  const shell = new Shell({ fs: fs, env: { KEEP: "exported" } }).use(nodeCommands({ runtime }));
  try {
    const result = await shell.exec(`node --env-file=owned.env -e 'console.log(process.env.AUDIT, process.env.KEEP, process.env.QUOTED, process.env.HASH)'`);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stdout, "owned-public exported two\nlines value\n");
    const next = await shell.exec(`node --env-file-if-exists missing.env -p 'process.env.AUDIT'`);
    assert.equal(next.exitCode, 0, next.stderr);
    assert.equal(next.stdout, "undefined\n");
    assert.notEqual((await shell.exec("node --env-file missing.env -e 'console.log(1)'" )).exitCode, 0);
  } finally { await shell.dispose(); }
});

test("node forwards only explicitly supported runtime options and keeps finite budgets", async () => {
  let admitted: readonly string[] | undefined;
  const shell = new Shell({ fs: (createMemoryFuseFileSystem()) }).use(nodeCommands({ runtime: { ...runtime,
    node: { options: { "--max-old-space-size": "value", "--permission": "boolean", "--allow-fs-read": "value" } },
    async run(source, options) { admitted = options.nodeOptions; return run(source, options); },
  }, limits: { maxSteps: 1000 } }));
  try {
    const result = await shell.exec(`node --max-old-space-size 64 --permission --allow-fs-read=. -e 'console.log("local")'`);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.deepEqual(admitted, ["--max-old-space-size=64", "--permission", "--allow-fs-read=."]);
    assert.equal((await shell.exec(`node --max-old-space-size=64 -e 'while(true){}'`)).exitCode, 124);
    assert.equal((await shell.exec("node --max-old-space-size")).exitCode, 2);
  } finally { await shell.dispose(); }
  const unconfigured = new Shell({ fs: (createMemoryFuseFileSystem()) }).use(nodeCommands({ runtime }));
  try {
    const result = await unconfigured.exec("node --version");
    assert.equal(result.exitCode, 2);
    assert.ok(result.stderr.includes("runtime.node.version"));
    for (const option of ["--max-old-space-size=64", "--permission", "--allow-fs-read=."]) {
      assert.equal((await unconfigured.exec(`node ${option} -e 'console.log(1)'`)).exitCode, 2);
    }
    for (const option of ["--no-warnings", "--zero-fill-buffers"]) {
      assert.equal((await unconfigured.exec(`node ${option} -e 'console.log(1)'`)).exitCode, 2);
    }
  } finally { await unconfigured.dispose(); }
});

test("node env files share source and preload byte limits and skip only missing optional files", async () => {
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/one.env", Buffer.from("ONE=1111111111\n"));
  await writeFuseFile(fs, "/two.env", Buffer.from("TWO=2222222222\n"));
  await writeFuseFile(fs, "/setup.cjs", Buffer.from("globalThis.loaded = true;"));
  const shell = new Shell({ fs: fs }).use(nodeCommands({ runtime, limits: { maxSourceBytes: 40 } }));
  try {
    for (const command of [
      `node --env-file one.env --env-file two.env -e 'console.log(1)'`,
      `node --env-file one.env --require ./setup.cjs -e 'console.log(1)'`,
    ]) {
      const result = await shell.exec(command);
      assert.equal(result.exitCode, 124, result.stderr);
      assert.equal(result.stdout, "");
    }
    await mkdirFusePath(fs, "/directory");
    const directory = await shell.exec(`node --env-file-if-exists directory -e 'console.log(1)'`);
    assert.notEqual(directory.exitCode, 0);
    assert.equal(directory.stdout, "");
    const operand = await shell.exec(`node -e 'console.log(process.argv[1])' -- --version`);
    assert.equal(operand.stdout, "--version\n");
  } finally { await shell.dispose(); }
});

test("node rejects completion injection in runtime capability names", () => {
  assert.throws(() => createNodeCommand({ runtime: { ...runtime,
    node: { options: { "--bad'$(command)": "boolean" } },
  } }), /runtime.node.options/);
});

test("default node command uses QuickJS-NG, reports version, and reports missing files cleanly", async () => {
  const fs = createMemoryFuseFileSystem();
  const shell = new Shell({ fs: fs }).use(nodeCommands());
  try {
    const version = await shell.exec("node --version");
    assert.equal(version.exitCode, 0, version.stderr);
    assert.equal(version.stdout, "v22.0.0\n");
    const validHook = await shell.exec("node container_tools/mark_artifact_operation_started.mjs --operation-kind create --expected-output-count 5 --output-format xlsx");
    assert.equal(validHook.exitCode, 0, validHook.stderr);
    const missing = await shell.exec("node container_tools/mark_artifact_operation_started.mjs");
    assert.equal(missing.exitCode, 1);
    assert.match(missing.stderr, /ENOENT|no such file or directory/i);
  } finally { await shell.dispose(); }
});

test("node strips leading shebang lines in ESM .mjs files", async () => {
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/tool.mjs", Buffer.from("#!/usr/bin/env node\nconst args = process.argv.slice(2);\nconsole.log(args.join(\":\"));\n"));
  const shell = new Shell({ fs: fs }).use(nodeCommands());
  try {
    const res = await shell.exec("node /tool.mjs --operation-kind create");
    assert.equal(res.exitCode, 0, res.stderr);
    assert.equal(res.stdout, "--operation-kind:create\n");
  } finally { await shell.dispose(); }
});

test("node process global and node:process expose version, versions, platform, arch, and pid", async () => {
  const shell = new Shell({ fs: (createMemoryFuseFileSystem()) }).use(nodeCommands());
  try {
    const result = await shell.exec("node -e " + quote(`
      const proc = require("node:process");
      console.log(JSON.stringify({
        same: proc === process,
        version: process.version,
        nodeVersion: process.versions.node,
        platform: process.platform,
        arch: process.arch,
        pid: process.pid,
        execPath: process.execPath,
      }));
    `));
    assert.equal(result.exitCode, 0, result.stderr);
    assert.deepEqual(JSON.parse(result.stdout), {
      same: true,
      version: "v22.0.0",
      nodeVersion: "22.0.0",
      platform: "linux",
      arch: "x64",
      pid: 1,
      execPath: "/virtual/bin/node",
    });
  } finally {
    await shell.dispose();
  }
});

test("node supports os, crypto, util, url, and assert/strict builtins", async () => {
  const shell = new Shell({ fs: (createMemoryFuseFileSystem()), cwd: "/work" }).use(nodeCommands());
  try {
    const result = await shell.exec("node -e " + quote(String.raw`
      const os = require("node:os");
      const crypto = require("node:crypto");
      const util = require("node:util");
      const url = require("node:url");
      const assert = require("node:assert/strict");
      assert.strictEqual(os.platform(), "linux");
      assert.strictEqual(os.EOL, "\n");
      const digest = crypto.createHash("sha256").update("safe-bash").digest("hex");
      const hmac = crypto.createHmac("sha256", "secret").update("safe-bash").digest("hex");
      const uuid = crypto.randomUUID();
      assert.strictEqual(digest.length, 64);
      assert.strictEqual(hmac.length, 64);
      assert.strictEqual(uuid.length, 36);
      assert.strictEqual(util.format("hello %s %d", "world", 42), "hello world 42");
      assert.strictEqual(url.fileURLToPath("file:///work/data.json"), "/work/data.json");
      console.log(JSON.stringify({ digest, hmac, platform: os.platform(), eol: os.EOL === "\n" }));
    `));
    assert.equal(result.exitCode, 0, result.stderr);
    const parsed = JSON.parse(result.stdout);
    assert.equal(parsed.platform, "linux");
    assert.equal(parsed.eol, true);
    assert.equal(parsed.digest, "eae986056f8783cec14e6b8a1275b4b87acb17bd6c9da71ac0e5b2b60f877900");
  } finally {
    await shell.dispose();
  }
});
