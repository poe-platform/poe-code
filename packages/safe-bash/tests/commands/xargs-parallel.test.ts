import assert from "node:assert/strict";
import { test } from "node:test";
import { CommandRegistry, collectBytes, createCommandArguments, toByteSource, type ByteSource, type CommandContext, type CommandDefinition, type CommandHandler, type CommandInvoker } from "../../src/contracts/index.js";
import { shellValueFromBytes } from "../../src/contracts/value.js";
import { createStandardCommands, standardCommands } from "../../src/commands/index.js";
import { createAgentCommands, agentCommands } from "../../src/plugins/index.js";
import { createAgentCommands as createDefaultCommands, agentCommands as defaultCommands } from "../../src/index.js";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import type { ExecutionCommandsOptions as RootExecutionOptions } from "../../src/index.js";
import type { ExecutionCommandsOptions as DefaultExecutionOptions } from "../../src/index.js";

function deferred<Value = void>() {
  let resolve!: (value: Value) => void;
  let reject!: (reason: unknown) => void;
  const promise = new Promise<Value>((accept, decline) => { resolve = accept; reject = decline; });
  return { promise, resolve, reject };
}

async function until(predicate: () => boolean): Promise<void> {
  for (let turn = 0; turn < 1000 && !predicate(); turn++) await Promise.resolve();
  assert.equal(predicate(), true, "bounded microtask checkpoint was not reached");
}

function launch(args: readonly string[], overrides: Partial<CommandContext> = {}, definitions = createStandardCommands()) {
  const stdout: number[] = [];
  const stderr: number[] = [];
  const internalErrors: unknown[] = [];
  const controller = new AbortController();
  const context: CommandContext = {
    command: "xargs", args, cwd: "/", env: {}, fs: createMemoryFuseFileSystem(), signal: controller.signal,
    stdin: toByteSource("one two three"),
    stdout: { async write(chunk) { stdout.push(...chunk); } },
    stderr: { async write(chunk) { stderr.push(...chunk); } },
    onInternalError(error) { internalErrors.push(error); },
    ...overrides,
  };
  let settled = false;
  const promise = definitions.find(command => command.name === "xargs")!.execute(context);
  const completion = Promise.resolve(promise);
  void completion.then(() => { settled = true; }, () => { settled = true; });
  return { completion, context, stdout, stderr, internalErrors, controller, get settled() { return settled; } };
}

test("xargs reuses the lowest free environment slot while another child is held", async () => {
  const held = deferred();
  const slots: string[] = [];
  const definitions = createStandardCommands({ execute: async context => {
    slots.push(context.env.SLOT!);
    assert.equal(context.env.KEEP, "inherited");
    if (context.args[0] === "one") await held.promise;
    return { exitCode: 0 };
  } });
  const run = launch(["-P2", "-n1", "--process-slot-var=SLOT", "capture"], { env: { SLOT: "parent", KEEP: "inherited" } }, definitions);
  try {
    await until(() => slots.length === 3 || run.settled);
    assert.deepEqual(slots, ["0", "1", "1"]);
    assert.equal(run.context.env.SLOT, "parent");
  } finally { held.resolve(); await run.completion; }
  assert.equal((await run.completion).exitCode, 0);
});

for (const args of [["--process-slot-var"], ["--process-slot-var="], ["--process-slot-var=A=B"], ["--process-slot-var=A\0B"]]) test(`xargs rejects invalid slot variable ${JSON.stringify(args)}`, async () => {
  let calls = 0;
  const run = launch(args, { invoke: async () => { calls++; return { exitCode: 0 }; } });
  assert.equal((await run.completion).exitCode, 2);
  assert.equal(calls, 0);
});

for (const entry of [
  { args: [], cap: undefined, expected: 1 },
  { args: ["-P1"], cap: undefined, expected: 1 },
  { args: ["-P2"], cap: undefined, expected: 2 },
  { args: ["-P0"], cap: undefined, expected: 6 },
  { args: ["-P9"], cap: undefined, expected: 6 },
  { args: ["-P0"], cap: Infinity, expected: 6 },
  { args: ["--max-procs=9"], cap: 2, expected: 2 },
  { args: ["-P", "0"], cap: 2, expected: 2 },
]) test(`xargs capacity ${entry.args.join(" ") || "default"}, cap ${entry.cap ?? "default"}`, async () => {
  const releases = Array.from({ length: 6 }, () => deferred());
  const starts: string[] = [];
  let active = 0;
  let maximum = 0;
  let pulls = 0;
  const execute: CommandHandler = async context => {
    const index = starts.length;
    starts.push(context.args[0]!);
    active++;
    maximum = Math.max(maximum, active);
    await releases[index]!.promise;
    active--;
    return { exitCode: 0 };
  };
  const input = (async function* () {
    for (const word of ["one", "two", "three", "four", "five", "six"]) {
      pulls++;
      yield new TextEncoder().encode(`${word} `);
    }
  })();
  const definitions = createStandardCommands({ execute, ...(entry.cap === undefined ? {} : { execution: { maxParallelProcesses: entry.cap } }) });
  const run = launch([...entry.args, "-n1", "capture"], { stdin: input }, definitions);
  try {
    await until(() => starts.length >= entry.expected || run.settled);
    assert.equal(starts.length, entry.expected, new TextDecoder().decode(Uint8Array.from(run.stderr)));
    for (let turn = 0; turn < 50; turn++) await Promise.resolve();
    assert.equal(pulls, entry.expected, "full slots must stop input pulls");
    releases[0]!.resolve();
    if (entry.expected < 6) {
      await until(() => starts.length === entry.expected + 1 || run.settled);
      assert.equal(starts.length, entry.expected + 1);
    }
  } finally {
    for (const release of releases) release.resolve();
    await run.completion.catch(() => {});
  }
  assert.equal((await run.completion).exitCode, 0);
  assert.equal(maximum, entry.expected);
  assert.equal(starts.length, 6);
});

for (const cap of [0, -1, 1.5, NaN, -Infinity, Number.MAX_SAFE_INTEGER + 1, null, "2"]) {
  for (const [name, factory] of [["standard", createStandardCommands], ["agent", createAgentCommands], ["browser", createDefaultCommands]] as const) {
    test(`${name} rejects invalid execution cap ${String(cap)}`, () => {
      assert.throws(() => factory({ execution: { maxParallelProcesses: cap as number } }), /maxParallelProcesses/u);
    });
  }
}

test("throwing result access stops admission, cancels siblings and retains public error mapping", async () => {
  const release = deferred();
  const first = deferred();
  const signals: AbortSignal[] = [];
  let accessed = false;
  const run = launch(["-P2", "-n1", "capture"], { invoke: async (_command, args, options) => {
    signals.push(options!.signal!);
    if (args[0] === "one") {
      await first.promise;
      return { get exitCode(): number { accessed = true; throw false; } };
    }
    await release.promise;
    return { exitCode: 0 };
  } });
  try {
    await until(() => signals.length === 2 || run.settled);
    assert.equal(signals.length, 2);
    first.resolve();
    await until(() => accessed || run.settled);
    for (let turn = 0; turn < 40; turn++) await Promise.resolve();
    assert.equal(signals[1]!.aborted, true);
    assert.equal(run.settled, false);
    assert.deepEqual(run.stderr, []);
    assert.deepEqual(run.internalErrors, []);
    release.resolve();
    assert.equal((await run.completion).exitCode, 1);
    assert.equal(new TextDecoder().decode(Uint8Array.from(run.stderr)), "xargs: internal error\n");
    assert.equal(run.internalErrors.length, 1);
    assert.equal(run.internalErrors[0], false);
    assert.equal(signals.length, 2);
  } finally { first.resolve(); release.resolve(); run.controller.abort(); await run.completion.catch(() => {}); }
});

for (const reason of [undefined, null, false, 0, ""]) test(`mapped failure ${String(reason)} waits for admitted siblings`, async () => {
  const first = deferred();
  const release = deferred();
  const signals: AbortSignal[] = [];
  const run = launch(["-P2", "-n1", "capture"], { invoke: async (_name, args, options) => {
    signals.push(options!.signal!);
    if (args[0] === "one") { await first.promise; throw reason; }
    await release.promise;
    options!.signal!.throwIfAborted();
    return { exitCode: 0 };
  } });
  try {
    await until(() => signals.length === 2 || run.settled);
    assert.equal(signals.length, 2);
    first.resolve();
    await until(() => signals[1]!.aborted);
    assert.equal(run.settled, false);
    assert.deepEqual(run.stderr, []);
    assert.deepEqual(run.internalErrors, []);
    release.resolve();
    assert.equal((await run.completion).exitCode, 1);
    assert.equal(new TextDecoder().decode(Uint8Array.from(run.stderr)), "xargs: internal error\n");
    assert.equal(run.internalErrors.length, 1);
    assert.equal(run.internalErrors[0], reason);
    assert.equal(signals.length, 2);
  } finally { first.resolve(); release.resolve(); await run.completion.catch(() => {}); }
});

test("verbose write cancellation cannot admit the described child", async () => {
  const release = deferred();
  let writing = false;
  let calls = 0;
  const run = launch(["-P2", "-t", "-n1", "capture"], {
    stderr: { async write() { writing = true; await release.promise; } },
    invoke: async () => { calls++; return { exitCode: 0 }; },
  });
  try {
    await until(() => writing || run.settled);
    assert.equal(writing, true);
    run.controller.abort(false);
    release.resolve();
    await assert.rejects(run.completion, error => error === false);
    assert.equal(calls, 0);
  } finally { release.resolve(); await run.completion.catch(() => {}); }
});

for (const fixture of [
  { options: ["-n1"], input: "one 'bad", expected: [["one"]] },
  { options: ["-L1"], input: "one\ntwo 'bad", expected: [["one"]] },
  { options: ["-x", "-n2"], input: "one two three 'bad", expected: [["one", "two"]] },
]) for (const exitCode of [0, 7, 255]) test(`unmatched quotes drain admitted children without cancelling them: ${fixture.options}, status ${exitCode}`, async () => {
  const release = deferred();
  const captured: string[][] = [];
  let signal: AbortSignal | undefined;
  let inputClosed = false;
  const stdin = (async function* () {
    try { yield new TextEncoder().encode(fixture.input); }
    finally { inputClosed = true; }
  })();
  const run = launch(["-P2", ...fixture.options, "capture"], { stdin, invoke: async (_name, args, options) => {
    captured.push([...args]);
    signal = options!.signal!;
    await release.promise;
    return { exitCode };
  } });
  try {
    await until(() => inputClosed || run.settled);
    assert.equal(signal?.aborted, false);
    assert.equal(run.settled, false);
    assert.deepEqual(run.stderr, []);
    release.resolve();
    assert.equal((await run.completion).exitCode, exitCode === 255 ? 124 : exitCode ? 123 : 1);
    assert.deepEqual(captured, fixture.expected);
    assert.equal(signal?.aborted, false);
    assert.equal(new TextDecoder().decode(Uint8Array.from(run.stderr)), (exitCode === 255 ? "xargs: capture: exited with status 255; aborting\n" : "") + "xargs: unmatched quote in input\n");
  } finally { release.resolve(); await run.completion.catch(() => {}); }
});

test("a held slot survives many fast completions without repeated Promise.race", async context => {
  context.mock.method(Promise, "race", () => { assert.fail("xargs must not accumulate race reactions on held children"); });
  const held = deferred();
  const starts: string[] = [];
  const run = launch(["-P2", "-n1", "capture"], {
    stdin: toByteSource("held a b c d e f g h"),
    invoke: async (_name, args) => { starts.push(args[0]!); if (args[0] === "held") await held.promise; return { exitCode: 0 }; },
  });
  try {
    await until(() => starts.length === 9 || run.settled);
    assert.equal(starts.length, 9);
    assert.equal(run.settled, false);
    held.resolve();
    assert.equal((await run.completion).exitCode, 0);
  } finally { held.resolve(); await run.completion.catch(() => {}); }
});

test("configuration is captured at factory construction", async () => {
  const execution = { maxParallelProcesses: 1 };
  const definitions = createStandardCommands({ execution });
  execution.maxParallelProcesses = 4;
  const release = deferred();
  let starts = 0;
  const run = launch(["-P0", "-n1", "capture"], { invoke: async () => { starts++; await release.promise; return { exitCode: 0 }; } }, definitions);
  try {
    await until(() => starts === 1 || run.settled);
    for (let turn = 0; turn < 50; turn++) await Promise.resolve();
    assert.equal(starts, 1);
  } finally { release.resolve(); await run.completion; }
});

for (const args of [["-P", "-1"], ["-P1.5"], ["-P9007199254740992"], ["-P"]]) {
  test(`invalid parallel option ${args.join(" ")} starts no children`, async () => {
    let calls = 0;
    const run = launch(args, { invoke: async () => { calls++; return { exitCode: 0 }; } });
    assert.equal((await run.completion).exitCode, 2);
    assert.equal(calls, 0);
  });
}

for (const terminal of [255, 126, 127]) test(`terminal ${terminal} stops intake and drains without cancelling sibling`, async () => {
  const releases = [deferred<number>(), deferred<number>()];
  const starts: string[] = [];
  const signals: AbortSignal[] = [];
  const run = launch(["-P2", "-n1", "capture"], { invoke: async (_command, args, options) => {
    const index = starts.length;
    starts.push(args[0]!);
    signals.push(options!.signal!);
    return { exitCode: await releases[index]!.promise, launchFailure: terminal !== 255 };
  } });
  try {
    await until(() => starts.length === 2 || run.settled);
    assert.equal(starts.length, 2);
    releases[0]!.resolve(terminal);
    for (let turn = 0; turn < 80; turn++) await Promise.resolve();
    assert.equal(run.settled, false);
    assert.equal(starts.length, 2);
    assert.equal(signals[1]!.aborted, false);
    releases[1]!.resolve(7);
    assert.equal((await run.completion).exitCode, terminal === 255 ? 124 : terminal);
    assert.equal(new TextDecoder().decode(Uint8Array.from(run.stderr)), terminal === 255 ? "xargs: capture: exited with status 255; aborting\n" : "");
  } finally {
    for (const release of releases) release.resolve(0);
    await run.completion.catch(() => {});
  }
});

test("first observed terminal result is sticky across reversed completion", async () => {
  const releases = [deferred<number>(), deferred<number>()];
  let starts = 0;
  const run = launch(["-P2", "-n1", "capture"], { invoke: async () => ({ exitCode: await releases[starts++]!.promise, launchFailure: true }) });
  try {
    await until(() => starts === 2 || run.settled);
    assert.equal(starts, 2);
    releases[1]!.resolve(127);
    for (let turn = 0; turn < 50; turn++) await Promise.resolve();
    releases[0]!.resolve(255);
    assert.equal((await run.completion).exitCode, 127);
  } finally {
    for (const release of releases) release.resolve(0);
    await run.completion.catch(() => {});
  }
});

test("xargs stops admission and awaits one abort diagnostic when parallel children exit 255", async () => {
  const children = deferred();
  const diagnostic = deferred();
  const writes: string[] = [];
  let starts = 0;
  const run = launch(["-P2", "-n1", "capture"], {
    invoke: async () => { starts++; await children.promise; return { exitCode: 255 }; },
    stderr: { async write(bytes) { writes.push(new TextDecoder().decode(bytes)); await diagnostic.promise; } },
  });
  try {
    await until(() => starts === 2 || run.settled);
    assert.equal(starts, 2);
    children.resolve();
    await until(() => writes.length > 0 || run.settled);
    for (let turn = 0; turn < 80; turn++) await Promise.resolve();
    assert.deepEqual(writes, ["xargs: capture: exited with status 255; aborting\n"]);
    assert.equal(starts, 2);
    assert.equal(run.settled, false);
    diagnostic.resolve();
    assert.equal((await run.completion).exitCode, 124);
  } finally { children.resolve(); diagnostic.resolve(); await run.completion.catch(() => {}); }
});

for (const reason of [undefined, null, false, 0, ""]) {
  for (const synchronous of [true, false]) test(`ordinary ${synchronous ? "throw" : "rejection"} retains public mapping for ${String(reason)}`, async () => {
    const invoke: CommandInvoker = synchronous ? () => { throw reason; } : () => Promise.reject(reason);
    const run = launch(["-P2", "-n1", "capture"], { invoke });
    assert.equal((await run.completion).exitCode, 1);
    assert.equal(new TextDecoder().decode(Uint8Array.from(run.stderr)), "xargs: internal error\n");
    assert.equal(run.internalErrors.length, 1);
    assert.equal(run.internalErrors[0], reason);
  });
}

test("fatal completion interrupts pending intake and joins iterator retirement", async () => {
  const child = deferred<number>();
  const retirement = deferred();
  const pendingRead = deferred<IteratorResult<Uint8Array>>();
  let pulls = 0;
  let returns = 0;
  let starts = 0;
  const stdin: ByteSource = { [Symbol.asyncIterator]() { return {
    next() {
      pulls++;
      return pulls === 1 ? Promise.resolve({ done: false, value: new TextEncoder().encode("one ") }) : pendingRead.promise;
    },
    async return() {
      returns++;
      pendingRead.resolve({ done: true, value: undefined });
      await retirement.promise;
      return { done: true, value: undefined };
    },
  }; } };
  const run = launch(["-P2", "-n1", "capture"], { stdin, invoke: async () => { starts++; return { exitCode: await child.promise }; } });
  try {
    await until(() => pulls === 2 || run.settled);
    assert.equal(starts, 1);
    child.resolve(255);
    await until(() => returns > 0 || run.settled);
    assert.equal(returns, 1);
    assert.equal(run.settled, false);
    retirement.resolve();
    assert.equal((await run.completion).exitCode, 124);
  } finally {
    child.resolve(0);
    pendingRead.resolve({ done: true, value: undefined });
    retirement.resolve();
    await run.completion.catch(() => {});
  }
});

test("backpressured output keeps child slots and preserves borrowed bytes until writes finish", async () => {
  const writes: number[][] = [];
  const release = deferred();
  let starts = 0;
  const run = launch(["-P2", "-n1", "capture"], {
    stdout: { async write(chunk) { await release.promise; writes.push(Array.from(chunk)); } },
  }, createStandardCommands({ execute: async context => {
    starts++;
    const bytes = Uint8Array.of(context.args[0]!.charCodeAt(0), 255);
    await context.stdout.write(bytes);
    bytes.fill(0);
    return { exitCode: 0 };
  } }));
  try {
    await until(() => starts === 2 || run.settled);
    assert.equal(starts, 2);
    assert.equal(run.settled, false);
    assert.deepEqual(writes, []);
  } finally { release.resolve(); await run.completion; }
  assert.deepEqual(writes, [[111, 255], [116, 255], [116, 255]]);
});

test("parallel replacement preserves fixed raw bytes and literal argv with default-empty child stdin", async () => {
  const argumentValues = createCommandArguments(["-P2", "-I", "{}", "capture", shellValueFromBytes(Uint8Array.of(255, 123, 125, 254))]);
  const seen: number[][] = [];
  const run = launch(argumentValues.args, { argumentValues, stdin: toByteSource("A\nB\n"), invoke: async (_name, _args, options) => {
    seen.push(Array.from(options!.argumentValues!.bytes(0)!));
    assert.equal(options!.stdinIsDefault, true);
    assert.equal((await collectBytes(options!.stdin!, { maxBytes: 0 })).byteLength, 0);
    return { exitCode: 0 };
  } });
  assert.equal((await run.completion).exitCode, 0);
  assert.deepEqual(seen, [[255, 65, 254], [255, 66, 254]]);
});

for (const entry of [
  { args: ["-0", "-n1"], input: "a b\0c\0", expected: [["a b"], ["c"]] },
  { args: ["-d", ":", "-n1"], input: "a:b:", expected: [["a"], ["b"]] },
  { args: ["-n1"], input: "'a b' c\\ d", expected: [["a b"], ["c d"]] },
  { args: ["-n1", "-E", "stop"], input: "a stop b", expected: [["a"]] },
  { args: [], input: "", expected: [[]] },
  { args: ["-r"], input: "", expected: [] },
  { args: ["-s13"], input: "aa bbb c", expected: [["aa"], ["bbb"], ["c"]] },
]) test(`parallel parser compatibility ${JSON.stringify(entry)}`, async () => {
  const seen: string[][] = [];
  const run = launch(["-P2", ...entry.args, "capture"], { stdin: toByteSource(entry.input), invoke: async (_name, args) => {
    seen.push([...args]);
    return { exitCode: 0 };
  } });
  assert.equal((await run.completion).exitCode, 0);
  assert.deepEqual(seen, entry.expected);
});

for (const entry of [
  { args: ["-s13", "-x", "-n9", "capture"], input: "aa bbb", diagnostic: "command size limit exceeded" },
  { args: ["-s12", "capture"], input: "aaaa", diagnostic: "single argument exceeds command size limit" },
  { args: ["-s12", "-I{}", "capture", "{}"], input: "abcd", diagnostic: "expanded arguments exceed command size limit" },
]) test(`parallel size admission: ${entry.diagnostic}`, async () => {
  let starts = 0;
  const run = launch(["-P2", ...entry.args], { stdin: toByteSource(entry.input), invoke: async () => { starts++; return { exitCode: 0 }; } });
  assert.equal((await run.completion).exitCode, 2);
  assert.equal(starts, 0);
  assert.equal(new TextDecoder().decode(Uint8Array.from(run.stderr)), `xargs: ${entry.diagnostic}\n`);
});

test("reused producer buffers and split UTF-8 cannot change admitted argv", async () => {
  const buffer = new Uint8Array(4);
  const chunks = [[195], [169, 32], [120, 32]];
  const release = deferred();
  const seen: string[][] = [];
  let starts = 0;
  const stdin = (async function* () {
    for (const chunk of chunks) { buffer.fill(0); buffer.set(chunk); yield buffer.subarray(0, chunk.length); }
    buffer.fill(0);
  })();
  const run = launch(["-P2", "-n1", "capture"], { stdin, invoke: async (_name, args) => {
    starts++;
    await release.promise;
    seen.push([...args]);
    return { exitCode: 0 };
  } });
  try {
    await until(() => starts === 2 || run.settled);
    assert.equal(starts, 2);
    release.resolve();
    assert.equal((await run.completion).exitCode, 0);
    assert.deepEqual(seen, [["é"], ["x"]]);
  } finally { release.resolve(); await run.completion.catch(() => {}); }
});

test("default inventory includes execution commands; parallel local fallback really dispatches", async () => {
  const defaults = createDefaultCommands().map(command => command.name);
  assert.equal(defaults.includes("xargs"), true);
  assert.equal(defaults.includes("env"), true);
  assert.equal(new Set(defaults).size, defaults.length);
  for (const name of ["trash-put", "trash-list", "trash-restore"]) assert.equal(defaults.includes(name), true);
  for (const name of ["id", "whoami", "uname"]) assert.equal(defaults.includes(name), true);
  for (const name of ["lzma", "unlzma", "lzcat"]) assert.equal(defaults.includes(name), true);
  for (const name of ["sha512sum", "sha384sum", "sha224sum", "xq", "xmllint", "mdq"]) assert.equal(defaults.includes(name), true);
  const enabled = createDefaultCommands({ execution: { maxParallelProcesses: 2 } });
  assert.deepEqual(enabled.map(command => command.name), defaults);
  const run = launch(["-P0", "-n1", "echo"], {}, enabled);
  assert.equal((await run.completion).exitCode, 0);
  assert.equal(new TextDecoder().decode(Uint8Array.from(run.stdout)), "one\ntwo\nthree\n");
});

for (const family of ["standard", "agent", "browser"] as const) {
  for (const plugin of [false, true]) test(`${family} ${plugin ? "plugin" : "factory"} forwards execution cap and invoke`, async () => {
    const option = { execution: { maxParallelProcesses: 2 } satisfies RootExecutionOptions & DefaultExecutionOptions };
    let definitions: readonly CommandDefinition[];
    if (plugin) {
      const commands = new CommandRegistry();
      const selected = family === "standard" ? standardCommands(option) : family === "agent" ? agentCommands(option) : defaultCommands(option);
      await selected.setup({ commands, use() {}, registerFileSystem() {} });
      definitions = commands.list();
    } else definitions = family === "standard" ? createStandardCommands(option) : family === "agent" ? createAgentCommands(option) : createDefaultCommands(option);
    const release = deferred();
    let starts = 0;
    const run = launch(["-P0", "-n1", "capture"], { invoke: async () => { starts++; await release.promise; return { exitCode: 0 }; } }, definitions);
    try {
      await until(() => starts >= 2 || run.settled);
      assert.equal(starts, 2);
      for (let turn = 0; turn < 50; turn++) await Promise.resolve();
      assert.equal(starts, 2);
    } finally { release.resolve(); await run.completion; }
    assert.equal(starts, 3);
  });
}
