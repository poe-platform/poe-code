import { recordedNative } from "../helpers/recorded-native.js";
import { linkFusePath, mkdirFusePath, readFuseFile, setattrFusePath, statFusePath, symlinkFusePath, writeFuseFile } from "@poe-code/safe-fs/runtime-core";

import assert from "node:assert/strict";
import test from "node:test";

import { agentCommands, FsError, Shell, ShellLimitError, standardCommands } from "../../src/index.js";
import { streamCommands } from "../../src/commands/streams.js";
import { findCommands } from "../../src/commands/find.js";
import { chunks, fixture, run } from "./helpers.js";

for (const mode of ["-n", "-c"]) test(`tail ${mode} reads only the regular-file suffix`, async () => {
  const content = Array.from({ length: 1025 }, (_, i) => `${String(i).padStart(8, "0")} ${"x".repeat(118)}\n`).join("");
  const fs = await fixture({ log: content });
  const read = fs.read.bind(fs);
  let bytesRead = 0;
  fs.read = async (...args) => {
    const bytes = await read(...args);
    bytesRead += bytes.length;
    return bytes;
  };
  const result = await run("tail", [mode, mode === "-n" ? "10" : "1280", "log"], { fs, commands: streamCommands() });
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stdout, content.slice(-1280));
  assert.ok(bytesRead <= 65536 + 1280, `read ${bytesRead} bytes for a 1280-byte suffix`);
});

test("snapshot tail matches GNU bytes across record and block boundaries", async () => {
  const oracle = "tail";
  for (const [content, cases] of [
    ["", [["-n", "1"], ["-c", "5"], ["-z", "-n", "2"]]],
    ["\n", [["-n", "0"], ["-n", "1"]]],
    ["first\nsecond\nthird", [["-n", "1"], ["-n", "2"], ["-n", "20"], ["-c", "5"], ["-c", "999999"], ["-n", "+2"], ["-c", "+2"]]],
    ["first\nsecond\nthird\n", [["-n", "1"], ["-n", "2"], ["-c", "5"]]],
    ["a\0b\0c\0", [["-z", "-n", "2"], ["-n", "1"]]],
    [`first\n${"x".repeat(131073)}\nlast\n`, [["-n", "1"], ["-n", "2"], ["-c", "5"]]],
    [`first\n${"x".repeat(65535)}\nlast`, [["-n", "2"], ["-c", "5"]]],
    ["a\n\n\n", [["-n", "2"], ["-z", "-n", "2"]]],
  ] as const) {
    const fs = await fixture({ log: content });
    for (const args of cases) {
      const expected = recordedNative(import.meta.url, 0, oracle, args, { input: content });
      assert.equal(expected.status, 0, String(expected.stderr));
      const actual = await run("tail", [...args, "log"], { fs, commands: streamCommands() });
      assert.equal(actual.exitCode, 0, actual.stderr);
      assert.deepEqual(actual.stdoutBytes, expected.stdout, JSON.stringify({ args, length: content.length }));
    }
  }
});

for (const capability of ["snapshot", "seek"]) test(`tail streams when ${capability} is unsupported`, async () => {
  const content = "first\nsecond\nlast\n";
  const fs = await fixture({ log: content });
  if (capability === "snapshot") fs.openSnapshot = async () => { throw new FsError("ENOTSUP"); };
  else fs.fileInfo = async () => ({ seekable: false });
  const read = fs.read.bind(fs);
  let consumed = 0;
  fs.read = async (...args) => { const chunk = await read(...args); consumed += chunk.length; return chunk; };
  const actual = await run("tail", ["-n", "1", "log"], { fs, commands: streamCommands() });
  assert.equal(actual.exitCode, 0, actual.stderr);
  assert.equal(actual.stdout, "last\n");
  assert.equal(consumed, content.length);
});

test("tail keeps one snapshot across short borrowed reads and concurrent replacement", async () => {
  const content = Buffer.from("first\nsecond\nthird\n");
  const fs = await fixture({ log: content });
  const read = fs.read.bind(fs), release = fs.release.bind(fs);
  const borrowed = Buffer.alloc(3);
  let changed = false, released = 0;
  fs.read = async (...args) => {
    args[3] = Math.min(args[3], borrowed.length);
    const chunk = await read(...args);
    borrowed.set(chunk);
    if (!changed) { changed = true; await writeFuseFile(fs, "/work/log", Buffer.from("replacement\n")); }
    return borrowed.subarray(0, chunk.length);
  };
  fs.release = async (...args) => { released++; borrowed.fill(0); await release(...args); };
  const actual = await run("tail", ["-n", "2", "log"], { fs, commands: streamCommands() });
  assert.equal(actual.exitCode, 0, actual.stderr);
  assert.equal(actual.stdout, "second\nthird\n");
  assert.ok(released >= 1);
});

for (const stop of ["budget", "cancel", "read error", "cleanup during acquisition"]) test(`snapshot tail releases its handle after ${stop}`, async () => {
  const fs = await fixture({ log: "first\nsecond\nthird\n" });
  const controller = new AbortController();
  const cleanups: Array<() => void | Promise<void>> = [];
  const open = fs.openSnapshot!.bind(fs), release = fs.release.bind(fs), read = fs.read.bind(fs);
  let opened = 0, released = 0;
  fs.openSnapshot = async (...args) => {
    const handle = await open(...args);
    opened++;
    if (stop === "cleanup during acquisition") void cleanups[0]!();
    return handle;
  };
  fs.release = async (...args) => { released++; await release(...args); };
  fs.read = async (...args) => {
    if (stop === "read error") throw new FsError("EIO");
    const bytes = await read(...args);
    if (stop === "cancel") controller.abort(new Error("cancel tail"));
    return bytes;
  };
  const tail = streamCommands().find(command => command.name === "tail")!;
  const running = run("tail", ["-n", "1", "log"], { fs, signal: controller.signal, commands: [{ ...tail, execute: context => tail.execute({
    ...context,
    registerCleanup(cleanup) { cleanups.push(cleanup); },
    ...(stop === "budget" ? { inputBudget: { maxBytes: 2, check(total: number) { if (total > 2) throw new FsError("EFBIG"); } } } : {}),
  }) }] });
  if (stop === "cancel") await assert.rejects(running, controller.signal.reason);
  else {
    const result = await running;
    assert.equal(result.exitCode, 1);
    assert.equal(result.stdout, "");
  }
  await Promise.all(cleanups.map(cleanup => cleanup()));
  assert.equal(opened, 1);
  assert.equal(released, 1);
});

for (const script of [
  "head -c 1 /dev/stdin; cat /dev/stdin",
  "head -c 1 /dev/stdin; cat",
  "head -c 1; cat /dev/stdin",
  "head -c 1 /dev/fd/0; head -c 1; cat /dev/stdin",
  "exec 3<&0; head -c 1 /dev/fd/3; cat",
  "exec 3<&0; head -c 1 /dev/fd/3; exec 3<replacement; cat /dev/fd/3; cat",
]) test(`native descriptor aliases retain unread input: ${script}`, async () => {
  const fs = await fixture({ replacement: "new" });
  const shell = new Shell({ fs: fs, cwd: "/work" }).use(standardCommands());
  try {
    const result = await shell.exec(script, { stdin: "ABC" });
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stdout, script.includes("3<replacement") ? "AnewBC" : "ABC");
  } finally { await shell.dispose(); }
});

test("native descriptor aliases retain bounded chunks across empty producer fragments", async () => {
  const fs = await fixture({});
  const shell = new Shell({ fs: fs }).use(standardCommands());
  const content = "a".repeat(65537) + "BC" + "d".repeat(65537);
  const stdin = (async function* () {
    yield new Uint8Array();
    yield new TextEncoder().encode(content.slice(0, 65538));
    yield new Uint8Array();
    yield new TextEncoder().encode(content.slice(65538));
  })();
  try {
    const result = await shell.exec("head -c 65537 /dev/stdin; head -c 1; cat /dev/stdin", { stdin });
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stdout, content);
  } finally { await shell.dispose(); }
});

test("native descriptor empty-fragment reads yield to cancellation", async () => {
  const shell = new Shell({ fs: (await fixture({})) }).use(standardCommands());
  const controller = new AbortController();
  const reason = new Error("stop empty descriptor producer");
  let pulls = 0;
  const stdin = (async function* () {
    setImmediate(() => controller.abort(reason));
    while (pulls++ < 1024) yield new Uint8Array();
    yield new TextEncoder().encode("too late");
  })();
  try {
    await assert.rejects(shell.exec("head -c 1 /dev/stdin", { stdin, signal: controller.signal }), error => error === reason);
    assert.ok(pulls < 1024);
  } finally { await shell.dispose(); }
});

test("releasing a partial native descriptor read preserves the shared stdin cursor", async () => {
  const fs = await fixture({});
  const shell = new Shell({ fs: fs }).use(standardCommands());
  shell.commands.register({ name: "take", async execute(context) {
    const core = context.fs;
    const dev = await core.lookup(core.root, new TextEncoder().encode("dev"));
    const entry = await core.lookup(dev.ino, new TextEncoder().encode("stdin"));
    const handle = await core.open(entry.ino, { special: "character" });
    try {
      const bytes = await core.read(entry.ino, handle, 0n, 1);
      assert.deepEqual(bytes, new TextEncoder().encode("A"));
      bytes.fill(0);
    } finally {
      await core.release(entry.ino, handle);
      await core.forget(entry.ino, 1);
      await core.forget(dev.ino, 1);
    }
    return { exitCode: 0 };
  } });
  try {
    const result = await shell.exec("take; cat /dev/stdin", { stdin: "ABC" });
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stdout, "BC");
  } finally { await shell.dispose(); }
});

for (const poisonLegacy of [false, true]) {
  for (const [command, expected] of [["cat", "alpha\nbeta\n"], ["grep -c alpha", "1\n"], ["grep alpha", "alpha\n"]]) {
    test(`${command} reads through the native FUSE core (${poisonLegacy ? "legacy reads disabled" : "ordinary memory"})`, async () => {
      const fs = await fixture({ input: "alpha\nbeta\n" });
      const core = { ...fs };
      assert.ok(core);
      let reads = 0;
      let opened = 0;
      let released = 0;
      let lookedUp = 0;
      let forgotten = 0;
      Object.assign(fs, {
        ...core,
        async lookup(...args: Parameters<typeof core.lookup>) { const entry = await core.lookup(...args); lookedUp++; return entry; },
        async forget(...args: Parameters<typeof core.forget>) { await core.forget(...args); forgotten += args[1]; },
        async open(...args: Parameters<typeof core.open>) { const handle = await core.open(...args); opened++; return handle; },
        ...(core.openSnapshot ? { async openSnapshot(...args: Parameters<NonNullable<typeof core.openSnapshot>>) {
          const handle = await core.openSnapshot!(...args); opened++; return handle;
        } } : {}),
        async read(...args: Parameters<typeof core.read>) { reads++; return core.read(...args); },
        async release(...args: Parameters<typeof core.release>) { await core.release(...args); released++; },
      });
      if (poisonLegacy) {
        const open = fs.open;
        fs.open = (...args) => {
          assert.notEqual(typeof args[0], "string", "open must receive an inode");
          return open(...args);
        };
      }
      const shell = new Shell({ fs: fs, cwd: "/work" }).use(standardCommands());
      try {
        const result = await shell.exec(`${command} input`);
        assert.equal(result.exitCode, 0, result.stderr);
        assert.equal(result.stdout, expected);
        assert.ok(reads > 0, `${command} must perform native positioned reads`);
        assert.ok(opened > 0);
        assert.equal(released, opened);
        assert.equal(forgotten, lookedUp);
      } finally { await shell.dispose(); }
    });
  }
}

test("Shell command completion destroys only its native acquisitions and rejects retained tokens", async () => {
  const fs = await fixture({ input: "owned" });
  const backing = { ...fs };
  let released = 0, forgotten = 0;
  Object.assign(fs, {
    ...backing,
    async release(...args: Parameters<typeof backing.release>) { released++; await backing.release(...args); },
    async forget(...args: Parameters<typeof backing.forget>) { forgotten += args[1]; await backing.forget(...args); },
    async destroy() { assert.fail("a command must not destroy its host filesystem"); },
  });
  let savedRead: (() => Promise<Uint8Array>) | undefined;
  const shell = new Shell({ fs: fs });
  shell.commands.register({ name: "acquire", async execute(context) {
    const core = context.fs;
    const directory = await core.lookup(core.root, new TextEncoder().encode("work"));
    const entry = await core.lookup(directory.ino, new TextEncoder().encode("input"));
    const fh = await core.open(entry.ino);
    savedRead = () => core.read(entry.ino, fh, 0n, 5);
    return { exitCode: 0 };
  } });
  try {
    assert.equal((await shell.exec("acquire")).exitCode, 0);
    assert.equal(released, 1);
    assert.equal(forgotten, 2);
    await assert.rejects(savedRead!(), { code: "EBADF" });
    assert.equal((await shell.exec("acquire")).exitCode, 0);
    assert.equal(released, 2);
    assert.equal(forgotten, 4);
    assert.equal((await backing.getattr(backing.root)).type, "directory");
  } finally { await shell.dispose(); }
});

for (const view of ["default", "override", "provided"] as const) test(`Shell device teardown preserves shared filesystem users (${view})`, async () => {
  const fs = await fixture({ input: "shared" });
  const backing = { ...fs };
  Object.assign(fs, {
    ...backing,
    async destroy() { assert.fail("Shell must not destroy a caller-provided filesystem"); },
  });
  const options = { fs: fs, cwd: "/work", ...(view === "provided" ? { deviceView: "provided" as const } : {}) };
  const first = new Shell(options).use(standardCommands());
  const second = new Shell(options).use(standardCommands());
  const execute = async (shell: Shell) => {
    const result = await shell.exec("cat input", view === "override" ? { fs:fs } : {});
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stdout, "shared");
  };
  try {
    await execute(first);
    await first.dispose();
    await execute(second);
    await execute(second);
    assert.equal((await backing.getattr(backing.root)).type, "directory");
  } finally { await first.dispose(); await second.dispose(); }
});

test("Shell disposal reports internal retirement failure from its owned device view", async () => {
  const fs = await fixture();
  const backing = { ...fs };
  const controller = new AbortController();
  const reason = new Error("cancel native acquisition");
  const cleanupFailure = new Error("device retirement failed");
  let forgotten = 0;
  Object.assign(fs, {
    ...backing,
    async lookup(...args: Parameters<typeof backing.lookup>) {
      const entry = await backing.lookup(...args);
      controller.abort(reason);
      return entry;
    },
    async forget(...args: Parameters<typeof backing.forget>) {
      await backing.forget(...args);
      forgotten += args[1];
      throw cleanupFailure;
    },
    async destroy() { assert.fail("Shell must not destroy its borrowed filesystem"); },
  });
  const shell = new Shell({ fs: fs });
  shell.commands.register({ name: "acquire", async execute(context) {
    const core = context.fs;
    await core.lookup(core.root, new TextEncoder().encode("work"));
    return { exitCode: 0 };
  } });
  await assert.rejects(shell.exec("acquire", { signal: controller.signal }), error => error === reason);
  await assert.rejects(shell.dispose(), error => error === cleanupFailure);
  assert.equal(forgotten, 1);
  assert.equal((await backing.getattr(backing.root)).type, "directory");
});

test("Shell execution retires its owned override device view after command cleanup", async () => {
  const fs = await fixture();
  const backing = { ...fs };
  const controller = new AbortController();
  const reason = new Error("cancel only this native acquisition");
  const cleanupFailure = new Error("override device retirement failed");
  let forgotten = 0;
  Object.assign(fs, {
    ...backing,
    async lookup(...args: Parameters<typeof backing.lookup>) {
      const entry = await backing.lookup(...args);
      controller.abort(reason);
      return entry;
    },
    async forget(...args: Parameters<typeof backing.forget>) {
      await backing.forget(...args);
      forgotten += args[1];
      throw cleanupFailure;
    },
    async destroy() { assert.fail("an execution must not destroy its borrowed filesystem"); },
  });
  const shell = new Shell({ fs: fs });
  shell.commands.register({ name: "acquire", async execute(context) {
    const core = context.fs;
    await assert.rejects(core.lookup(core.root, new TextEncoder().encode("work"), { signal: controller.signal }), error => error === reason);
    return { exitCode: 0 };
  } });
  try {
    await assert.rejects(shell.exec("acquire", { fs:fs }), error => error === cleanupFailure);
    assert.equal(forgotten, 1);
    assert.equal((await backing.getattr(backing.root)).type, "directory");
  } finally { await shell.dispose(); }
});

for (const failOuterCleanup of [false, true]) test(`Shell retires descriptor-owned children after lookup failure (${failOuterCleanup ? "outer cleanup fails" : "outer cleanup succeeds"})`, async () => {
  const fs = await fixture({ "/dev/ordinary": "owned" });
  const backing = { ...fs };
  const failure = new Error("intermediate directory cleanup failed");
  const outerFailure = new Error("outer cleanup failed");
  let acquired = 0, forgotten = 0;
  let directory: object | undefined;
  let outerDirectory: object | undefined;
  let failed = false;
  Object.assign(fs, {
    ...backing,
    async lookup(...args: Parameters<typeof backing.lookup>) {
      const entry = await backing.lookup(...args);
      acquired++;
      if (new TextDecoder().decode(args[1]) === "dev") directory = entry.ino;
      if (new TextDecoder().decode(args[1]) === "work") outerDirectory = entry.ino;
      return entry;
    },
    async forget(...args: Parameters<typeof backing.forget>) {
      await backing.forget(...args);
      forgotten += args[1];
      if (args[0] === directory && !failed) { failed = true; throw failure; }
      if (args[0] === outerDirectory && failOuterCleanup) throw outerFailure;
    },
    async destroy() { assert.fail("descriptor teardown must not destroy the shared filesystem"); },
  });
  const shell = new Shell({ fs: fs, deviceView: "provided" });
  shell.commands.register({ name: "inspect", async execute(context) {
    const core = context.fs;
    if (failOuterCleanup) await core.lookup(core.root, new TextEncoder().encode("work"));
    const dev = await core.lookup(core.root, new TextEncoder().encode("dev"));
    await assert.rejects(core.lookup(dev.ino, new TextEncoder().encode("ordinary")), error => error === failure);
    return { exitCode: 0 };
  } });
  try {
    await assert.rejects(shell.exec("inspect"), error => error === (failOuterCleanup ? outerFailure : failure));
    assert.equal(failed, true);
    assert.equal(acquired, failOuterCleanup ? 3 : 2);
    assert.equal(forgotten, acquired);
    assert.equal((await backing.getattr(backing.root)).type, "directory");
  } finally { await shell.dispose(); }
});

test("descriptor input limits abort the shell before recovery clauses can continue", async () => {
  const shell = new Shell({ fs: (await fixture()), limits: { maxInputBytes: 8 } }).use(standardCommands());
  const written: Uint8Array[] = [];
  try {
    await assert.rejects(shell.exec("printf 1234567890123456 | cat /dev/stdin || true; echo continued", {
      stdout: { async write(bytes) { written.push(bytes.slice()); } },
    }), error => error instanceof ShellLimitError && error.limit === "maxInputBytes");
    assert.equal(Buffer.concat(written).toString(), "");
  } finally { await shell.dispose(); }
});

test("Shell native input resolves symlinks before dotdot and follows device aliases", async () => {
  const fs = await fixture({ input: "wrong", "right/input": "right", "/dev/zero": "hidden backing file" });
  await mkdirFusePath(fs, "/work/right/sub");
  await symlinkFusePath(fs, "right/sub", "/work/alias");
  await symlinkFusePath(fs, "/dev/zero", "/work/zero");
  const open = fs.open;
  fs.open = (...args) => {
    assert.notEqual(typeof args[0], "string", "open must receive an inode");
    return open(...args);
  };
  const shell = new Shell({ fs: fs, cwd: "/work" }).use(standardCommands());
  try {
    const regular = await shell.exec("cat alias/../input");
    assert.equal(regular.exitCode, 0, regular.stderr);
    assert.equal(regular.stdout, "right");
    const device = await shell.exec("head -c 3 zero");
    assert.equal(device.exitCode, 0, device.stderr);
    assert.deepEqual(device.stdoutBytes, Uint8Array.of(0, 0, 0));
  } finally { await shell.dispose(); }
});

for (const [command, stop] of [
  ["head -c 1", "head"], ["cat", "output limit"], ["cat", "input limit"], ["cat", "cancel"], ["cat", "unsupported"],
  ["grep -c A", "input limit"], ["grep -c A", "cancel"], ["grep -c A", "unsupported"],
] as const) {
  test(`Shell native ${command} input releases resources after ${stop}`, async () => {
    const fs = await fixture({ input: new Uint8Array(256 * 1024).fill(65) });
    const core = { ...fs };
    assert.ok(core);
    const controller = new AbortController();
    const reason = new Error("native read cancelled");
    let reads = 0;
    let opened = 0;
    let released = 0;
    let lookedUp = 0;
    let forgotten = 0;
    let legacyReads = 0;
    Object.assign(fs, {
      ...core,
      async lookup(...args: Parameters<typeof core.lookup>) { const entry = await core.lookup(...args); lookedUp++; return entry; },
      async forget(...args: Parameters<typeof core.forget>) { await core.forget(...args); forgotten += args[1]; },
      async open(...args: Parameters<typeof core.open>) { const handle = await core.open(...args); opened++; return handle; },
      async openSnapshot(...args: Parameters<NonNullable<typeof core.openSnapshot>>) {
        if (typeof args[0] === "string") { legacyReads++; throw new Error("openSnapshot received a path instead of an inode"); }
        const handle = await core.openSnapshot!(...args); opened++; return handle;
      },
      async read(...args: Parameters<typeof core.read>) {
        reads++;
        if (stop === "unsupported") throw new FsError("ENOTSUP", { syscall: "read" });
        const bytes = await core.read(...args);
        if (stop === "cancel") controller.abort(reason);
        return bytes;
      },
      async release(...args: Parameters<typeof core.release>) { await core.release(...args); released++; },
    });
    const open = fs.open;
    fs.open = (...args) => {
      if (typeof args[0] === "string") { legacyReads++; throw new Error("open received a path instead of an inode"); }
      return open(...args);
    };
    const shell = new Shell({ fs: fs, cwd: "/work", limits: {
      ...(stop === "output limit" ? { maxOutputBytes: 8 } : {}),
      ...(stop === "input limit" ? { maxInputBytes: 8 } : {}),
    } }).use(standardCommands());
    const written: Uint8Array[] = [];
    try {
      const execution = shell.exec(`${command} input`, {
        signal: controller.signal,
        stdout: { async write(bytes) { written.push(bytes.slice()); } },
      });
      if (stop === "cancel") await assert.rejects(execution, error => error === reason);
      else if (stop === "input limit") await assert.rejects(execution,
        error => error instanceof ShellLimitError && error.limit === "maxInputBytes");
      else if (stop === "output limit") await assert.rejects(execution,
        error => error instanceof ShellLimitError && error.limit === "maxOutputBytes");
      else {
        const result = await execution;
        assert.equal(result.exitCode, stop === "head" ? 0 : command.startsWith("grep") ? 2 : 1, result.stderr);
        if (stop === "head") assert.equal(result.stdout, "A");
        else assert.match(result.stderr, /ENOTSUP/u);
      }
      assert.equal(Buffer.concat(written).toString(), stop === "head" ? "A" : "");
      assert.equal(reads, 1);
      assert.equal(opened, 1);
      assert.equal(released, opened);
      assert.equal(forgotten, lookedUp);
      assert.equal(legacyReads, 0);
    } finally { await shell.dispose(); }
  });
}

test("cat native input releases its handle when stdout refuses the first chunk", async () => {
  const fs = await fixture({ input: new Uint8Array(256 * 1024).fill(42) });
  const core = { ...fs };
  assert.ok(core);
  let reads = 0;
  let released = 0;
  let lookedUp = 0;
  let forgotten = 0;
  Object.assign(fs, {
    ...core,
    async lookup(...args: Parameters<typeof core.lookup>) { const entry = await core.lookup(...args); lookedUp++; return entry; },
    async forget(...args: Parameters<typeof core.forget>) { await core.forget(...args); forgotten += args[1]; },
    async read(...args: Parameters<typeof core.read>) { reads++; return core.read(...args); },
    async release(...args: Parameters<typeof core.release>) { await core.release(...args); released++; },
  });
  const result = await streamCommands().find(command => command.name === "cat")!.execute({
    command: "cat", args: ["input"], cwd: "/work", env: {}, fs: fs,
    signal: new AbortController().signal, stdin: chunks(""),
    stdout: { async write() { throw new Error("output refused"); } },
    stderr: { async write() {} },
  });
  assert.equal(result.exitCode, 1);
  assert.equal(reads, 1);
  assert.equal(released, 1);
  assert.equal(forgotten, lookedUp);
});

test("separate shells preserve retained tr stdout", async () => {
  const fs = await fixture();
  const first = new Shell({ fs: fs }).use(standardCommands());
  const second = new Shell({ fs: fs }).use(standardCommands());
  const retained: Uint8Array[] = [];
  assert.equal((await first.exec("echo hello | tr a-z A-Z", {
    stdout: { async write(chunk) { retained.push(chunk); } },
  })).exitCode, 0);
  assert.equal((await second.exec("echo world | tr a-z A-Z")).exitCode, 0);
  assert.equal(Buffer.concat(retained).toString(), "HELLO\n");
});

test("tail preserves retained stdout chunks across batches and oversized lines", async () => {
  const text = "first\n" + "x".repeat(17000) + "\n" + Array.from({ length: 1000 }, (_, i) => `line_${i}_abcdefghijklmno\n`).join("");
  const retained: Uint8Array[] = [];
  const result = await streamCommands().find(command => command.name === "tail")!.execute({
    command: "tail", args: ["-n", "1002"], cwd: "/work", env: {}, fs: (await fixture()),
    signal: new AbortController().signal, stdin: chunks(text, 4096),
    stdout: { async write(chunk) { retained.push(chunk); } },
    stderr: { async write() {} },
  });
  assert.equal(result.exitCode, 0);
  assert.ok(retained.length > 2);
  assert.equal(Buffer.concat(retained).toString(), text);
});

for (const syncInput of [false, true]) for (const syncOutput of [false, true]) {
  for (const [args, expected] of [
    [["a-z", "A-Z"], "AABBCCDD"],
    [["-d", "a"], "bbccdd"],
    [["-s", "a-z", "A-Z"], "ABCD"],
  ] as const) {
    test(`tr preserves retained stdout across chunks and invocations: ${args.join(" ")} (${syncInput ? "sync" : "async"} input, ${syncOutput ? "sync" : "async"} output)`, async () => {
      const retained: Uint8Array[] = [];
      const definition = streamCommands().find(command => command.name === "tr")!;
      const context = {
        command: "tr", args, cwd: "/work", env: {}, fs: (await fixture()),
        signal: new AbortController().signal,
        stdin: { [Symbol.asyncIterator]() {
          const iterator = [Buffer.from("aabb"), Buffer.from("ccdd")][Symbol.iterator]();
          return { ...(syncInput ? { tryNextSync: () => iterator.next() } : {}), next: async () => iterator.next() };
        } },
        stderr: { async write() {} },
      };
      const stdout = {
        async write(chunk: Uint8Array) { retained.push(chunk); },
        ...(syncOutput ? { writeSync(chunk: Uint8Array) { retained.push(chunk); return true; } } : {}),
      };
      const result = await definition.execute({ ...context, stdout });
      assert.equal(result.exitCode, 0);
      assert.equal(Buffer.concat(retained).toString(), expected);
      const later = await definition.execute({ ...context, args: ["a-z", "Z"], stdout: { async write() {} } });
      assert.equal(later.exitCode, 0);
      assert.equal(Buffer.concat(retained).toString(), expected);
    });
  }
}

for (const [command, args] of [
  ["tr", ["a", "b"]], ["tr", ["-s", "a", "b"]],
  ["tr", ["-d", "x"]], ["tr", ["-s", "a"]], ["tr", ["-ds", "x", "a"]],
  ["head", ["-n", "10"]], ["head", ["-n", "1"]], ["tail", ["-c", "+2"]],
] as const) {
  for (const syncClose of [true, false]) {
    for (const failure of ["reject", "throw", "abort"] as const) {
      test(`${command} ${args.join(" ")} closes input after ${failure} output (${syncClose ? "sync" : "async"} return)`, async () => {
        let closed = 0;
        let reads = 0;
        const controller = new AbortController();
        const signal = controller.signal;
        const iter = {
          tryNextSync() { reads++; return { done: false as const, value: Buffer.from("aaa\n") }; },
          async next() { return this.tryNextSync(); },
          async return() { closed++; return { done: true as const, value: undefined }; },
          ...(syncClose ? { syncReturn() { closed++; } } : {}),
        };
        const stdin = { abortSignal: signal, [Symbol.asyncIterator]: () => iter };
        const execution = streamCommands().find(entry => entry.name === command)!.execute({
          command, args, cwd: "/work", env: {}, fs: (await fixture()), signal,
          stdin,
          stdout: {
            ...(failure === "throw" ? { writeSync(): boolean { throw new Error("EPIPE"); } } : {}),
            write() {
              if (failure === "abort") { controller.abort(new Error("cancelled")); return new Promise<void>(() => {}); }
              return Promise.reject(new Error("EPIPE"));
            },
          },
          stderr: { async write() {} },
        });
        if (failure === "abort") await assert.rejects(Promise.resolve(execution), error => error === signal.reason);
        else assert.equal((await execution).exitCode, 1);
        assert.equal(reads, 1);
        assert.equal(closed, 1);
      });
    }
  }
}

for (const command of ["find", "tr"] as const) {
  for (const asyncInput of command === "tr" ? [false, true] : [false]) {
    for (const failure of ["reject", "throw", "abort"] as const) {
      test(`${command} isolates retained output after ${failure} (${asyncInput ? "async" : "sync"} input)`, async () => {
        const fs = await fixture({ alpha: "" });
        const controller = new AbortController();
        const definition = command === "find" ? findCommands(async () => ({ exitCode: 0 }))[0]!
          : streamCommands().find(entry => entry.name === "tr")!;
        const context = {
          command, args: command === "find" ? ["/work", "-name", "*"] : ["a", "b"], cwd: "/work", env: {}, fs: fs,
          _hasInfiniteFsOpsLimit: true,
          signal: controller.signal,
          stdin: { [Symbol.asyncIterator]() {
            let read = false;
            const next = () => { if (read) return { done: true as const, value: undefined }; read = true; return { done: false as const, value: Buffer.from("aaa") }; };
            return { ...(asyncInput ? {} : { tryNextSync: next }),
              next: async () => next(), syncReturn() {} };
          } },
          stderr: { async write() {} },
        };
        let borrowed: Uint8Array | undefined;
        const failingStdout = {
          ...(failure === "throw" ? { writeSync(bytes: Uint8Array): boolean { borrowed = bytes; throw new Error("EPIPE"); } } : { isPipeStage: true }),
          write(bytes: Uint8Array) {
            borrowed = bytes;
            if (failure === "throw") throw new Error("EPIPE");
            if (failure === "abort") { controller.abort(new Error("cancelled")); return new Promise<void>(() => {}); }
            return Promise.reject(new Error("EPIPE"));
          },
        };
        const execution = definition.execute({ ...context, stdout: failingStdout });
        if (failure === "abort") await assert.rejects(Promise.resolve(execution), error => error === controller.signal.reason);
        else assert.equal((await execution).exitCode, 1);
        assert.ok(borrowed);
        assert.equal(Buffer.from(borrowed).toString(), command === "find" ? "/work\n/work/alpha\n" : "bbb");
        assert.ok(borrowed.buffer.byteLength <= (command === "find" ? 8192 : 65536), "failed output retains bounded backing storage");
        const before = borrowed.slice();
        let recovered: Uint8Array | undefined;
        let recoveredText: string | undefined;
        const stdout = {
          writeSync(bytes: Uint8Array) { recovered = bytes; recoveredText = Buffer.from(bytes).toString(); return true; },
          async write(bytes: Uint8Array) { recovered = bytes; recoveredText = Buffer.from(bytes).toString(); },
        };
        const second = await definition.execute({ ...context, signal: new AbortController().signal,
          args: command === "find" ? ["/work", "-name", "alpha"] : ["a", "c"],
          stdout,
        });
        assert.equal(second.exitCode, 0);
        assert.ok(recovered);
        assert.equal(recoveredText, command === "find" ? "/work/alpha\n" : "ccc");
        assert.ok(recovered.buffer.byteLength <= (command === "find" ? 8192 : 65536), "subsequent output retains bounded backing storage");
        assert.notEqual(recovered.buffer, borrowed.buffer);
        assert.deepEqual(borrowed, before);
      });
    }
  }
}

for (const command of ["head", "tail"] as const) test(`${command} releases retired line backing before EOF`, async () => {
  const fs = await fixture(), commands = streamCommands(), push = Array.prototype.push;
  let queue: ({ bytes: Uint8Array } | undefined)[] | undefined;
  let retainedBytes: number | undefined;
  const stdin = (async function* () {
    for (const byte of [97, 98, 122]) yield Uint8Array.of(byte, 10);
    assert.ok(queue, "must observe the line queue before EOF");
    retainedBytes = [...new Set(queue.filter(line => line !== undefined).map(line => line.bytes.buffer))]
      .reduce((total, buffer) => total + buffer.byteLength, 0);
  })();
  Array.prototype.push = function <Entry>(this: Entry[], ...items: Entry[]): number {
    const entry = items[0] as { bytes?: unknown; terminated?: unknown } | undefined;
    if (items.length === 1 && entry?.bytes instanceof Uint8Array && typeof entry.terminated === "boolean"
      && Object.keys(entry).length === 2) queue = this as unknown as ({ bytes: Uint8Array } | undefined)[];
    return push.apply(this, items);
  };
  let result;
  try { result = await run(command, ["-n", command === "head" ? "-1" : "1"], { fs, commands, stdin }); }
  finally { Array.prototype.push = push; await fs.destroy(); }
  assert.equal(result.exitCode, 0);
  assert.equal(result.stderr, "");
  assert.equal(result.stdout, command === "head" ? "a\nb\n" : "z\n");
  assert.equal(retainedBytes, 1, "retired line records must not remain in the queue before EOF");
});

async function observeByteTail(command: "head" | "tail", count: number, sizes: number[], kind: "Buffer" | "Uint8Array", reuse: boolean) {
  const NativeUint8Array = Uint8Array;
  const nativeSlice = NativeUint8Array.prototype.slice;
  const nativePush = Array.prototype.push;
  const owned = new WeakSet<Uint8Array>();
  let queue: Uint8Array[] | undefined;
  let copiedBytes = 0;
  let allocations = 0;
  let maxBacking = 0;
  let maxSlots = 0;
  let checkpoints = 0;
  const input = Buffer.alloc(sizes.reduce((total, size) => total + size, 0));
  for (let index = 0; index < input.length; index++) input[index] = (index * 29 + 137) % 256;
  const backing = kind === "Buffer" ? Buffer.alloc(Math.max(...sizes) + 6) : new NativeUint8Array(Math.max(...sizes) + 6);
  backing.fill(0x7e);
  const stdout: Buffer[] = [];
  const stderr: Buffer[] = [];
  const fs = await fixture();
  let finalized = false;
  const source = (async function* () {
    let offset = 0;
    try {
      for (const size of sizes) {
        const expected = input.subarray(offset, offset + size);
        const chunk = reuse ? backing.subarray(3, 3 + size)
          : kind === "Buffer" ? Buffer.from(expected) : new NativeUint8Array(expected);
        if (reuse) chunk.set(expected);
        yield chunk;
        assert.deepEqual(Buffer.from(chunk), expected);
        const buffers = new Set(queue?.filter(Boolean).map(bytes => bytes.buffer));
        const retained = [...buffers].reduce((total, buffer) => total + buffer.byteLength, 0);
        maxBacking = Math.max(maxBacking, retained);
        maxSlots = Math.max(maxSlots, queue?.length ?? 0);
        checkpoints++;
        offset += size;
      }
    } finally {
      backing.fill(0);
      finalized = true;
    }
  })();
  globalThis.Uint8Array = new Proxy(NativeUint8Array, {
    construct(target, args) {
      const result = Reflect.construct(target, args) as Uint8Array;
      owned.add(result);
      allocations++;
      copiedBytes += result.byteLength;
      return result;
    },
  });
  NativeUint8Array.prototype.slice = function (start, end) {
    const result = nativeSlice.call(this, start, end);
    copiedBytes += result.byteLength;
    allocations++;
    return result;
  };
  Array.prototype.push = function <Entry>(this: Entry[], ...items: Entry[]): number {
    if (items.length === 1 && owned.has(items[0] as Uint8Array)) queue = this as Uint8Array[];
    return nativePush.apply(this, items);
  };
  let result;
  try {
    result = await streamCommands().find(definition => definition.name === command)!.execute({
      command, args: ["-c", `${command === "head" ? "-" : ""}${count}`], cwd: "/work", env: {}, fs: fs,
      signal: new AbortController().signal, stdin: source,
      stdout: { async write(bytes) { stdout.push(Buffer.from(bytes)); } },
      stderr: { async write(bytes) { stderr.push(Buffer.from(bytes)); } },
    });
  } finally {
    globalThis.Uint8Array = NativeUint8Array;
    NativeUint8Array.prototype.slice = nativeSlice;
    Array.prototype.push = nativePush;
  }
  assert.equal(result.exitCode, 0);
  assert.equal(Buffer.concat(stderr).toString(), "");
  assert.deepEqual(Buffer.concat(stdout), command === "head"
    ? input.subarray(0, Math.max(0, input.length - count)) : input.subarray(input.length - Math.min(count, input.length)));
  if (command === "tail" && count === 0) {
    assert.equal(finalized, false);
    assert.equal(checkpoints, 0);
    assert.equal(queue, undefined);
    assert.equal(allocations, 0);
  } else {
    assert.equal(finalized, true);
    assert.equal(checkpoints, sizes.length);
    assert.ok(queue, "observation must capture the owned queue");
  }
  return { copiedBytes, allocations, maxBacking, maxSlots, inputBytes: input.length };
}

for (const command of ["head", "tail"] as const) {
  for (const kind of ["Buffer", "Uint8Array"] as const) {
    for (const reuse of [false, true]) {
      test(`${command} byte trimming has linear copies for ${reuse ? "reused" : "immutable"} ${kind}`, async () => {
        for (const count of [37, 131, 521]) {
          const sizes = [count, ...Array<number>(count + 13).fill(1)];
          const observed = await observeByteTail(command, count, sizes, kind, reuse);
          assert.ok(observed.copiedBytes <= 2 * observed.inputBytes, JSON.stringify(observed));
          assert.ok(observed.allocations <= 2 * sizes.length, JSON.stringify(observed));
          assert.ok(observed.maxBacking <= 2 * count, JSON.stringify(observed));
          assert.ok(observed.maxSlots <= 1025 + count, JSON.stringify(observed));
        }
      });
    }
    test(`${command} byte queue releases oversized and consumed ${kind} backing with zero/empty controls`, async () => {
      for (const count of [0, 1, 37]) {
        const sizes = [0, 24577, 0, 24577, 0, 47, ...Array<number>(2051).fill(0), 59];
        const observed = await observeByteTail(command, count, sizes, kind, true);
        assert.ok(observed.maxBacking <= 2 * count, JSON.stringify(observed));
        assert.ok(observed.maxSlots <= 1025 + count, JSON.stringify(observed));
        assert.ok(observed.copiedBytes <= 2 * observed.inputBytes, JSON.stringify(observed));
      }
    });
  }
}

for (const kind of ["Buffer", "Uint8Array"] as const) {
  for (const [command, args, expected] of [
    ["tail", ["-c", "4"], [195, 169, 65, 10]],
    ["tail", ["-n", "1"], [0, 255, 195, 169, 65, 10]],
    ["head", ["-c", "-2"], [0, 255, 195, 169]],
  ] as const) {
    test(`${command} ${args.join(" ")} owns borrowed ${kind} native read windows`, async () => {
      const fs = await fixture({ input: "fixture" });
      const controller = new AbortController();
      const backing = kind === "Buffer" ? Buffer.alloc(11, 0x7e) : new Uint8Array(11).fill(0x7e);
      const window = backing.subarray(4, 7);
      let finalized = false;
      const core = { ...fs };
      assert.ok(core);
      let previous: number[] | undefined;
      Object.assign(fs, {
        ...core,
        // This synthetic producer only supports forward, three-byte reads.
        async fileInfo() { return { seekable: false }; },
        async read(_ino: unknown, _handle: unknown, offset: bigint, _size: number, options?: { signal?: AbortSignal }) {
          assert.equal(options?.signal, controller.signal);
          if (previous) assert.deepEqual([...window], previous);
          if (offset === 6n) return new Uint8Array();
          previous = offset === 0n ? [0, 255, 195] : [169, 65, 10];
          window.set(previous);
          return window;
        },
        async release(...args: Parameters<typeof core.release>) {
          if (previous) assert.deepEqual([...window], previous);
          window.fill(0);
          assert.equal(backing[3], 0x7e);
          assert.equal(backing[7], 0x7e);
          finalized = true;
          await core.release(...args);
        },
      });
      const result = await run(command, [...args, "input"], { fs: fs, signal: controller.signal });
      assert.deepEqual(result.stdoutBytes, Buffer.from(expected));
      assert.equal(result.stderr, "");
      assert.equal(result.exitCode, 0);
      assert.equal(finalized, true);
    });
  }
}

test("tail preserves explicit shell output admission and finalizes the source", async () => {
  const bytes = Buffer.alloc(9, 65);
  let finalized = false;
  const stdin = (async function* () {
    try { yield bytes; }
    finally { assert.equal(bytes.every(byte => byte === 65), true); finalized = true; }
  })();
  const shell = new Shell({ fs: (await fixture()), limits: { maxOutputBytes: 8 } }).use(standardCommands());
  const written: Uint8Array[] = [];
  try {
    await assert.rejects(shell.exec("tail -c 9", { stdin, stdout: { async write(chunk) { written.push(chunk.slice()); } } }),
      error => error instanceof ShellLimitError && error.limit === "maxOutputBytes");
  } finally { await shell.dispose(); }
  assert.deepEqual(written, []);
  assert.equal(finalized, true);
  const unlimited = await run("tail", ["-c", "9"], { stdin: bytes });
  assert.equal(unlimited.exitCode, 0, unlimited.stderr);
  assert.deepEqual(unlimited.stdoutBytes, bytes);
});

test("tail finalizes retained input without mutating it", async () => {
  const bytes = Buffer.alloc(64, 65);
  let finalized = false;
  const stdin = (async function* () {
    try { yield bytes; }
    finally { assert.equal(bytes.every(byte => byte === 65), true); finalized = true; }
  })();
  const result = await run("tail", ["-c", String(bytes.length)], { stdin });
  assert.equal(result.exitCode, 0);
  assert.deepEqual(result.stdoutBytes, bytes);
  assert.equal(result.stderr, "");
  assert.equal(finalized, true);
});

for (const action of ["accept", "cancel", "reject"] as const) {
  test(`head byte omission awaits sink ${action} before another borrowed read`, { timeout: 10_000 }, async context => {
    const fs = await fixture({ input: "fixture" });
    const events: string[] = [];
    const window = Buffer.alloc(9).subarray(3, 6);
    let finalized!: () => void;
    const finalization = new Promise<void>(resolve => { finalized = resolve; });
    const core = { ...fs };
    assert.ok(core);
    Object.assign(fs, {
      ...core,
      async read(_ino: unknown, _handle: unknown, offset: bigint) {
        if (offset > 0n) events.push("next");
        if (offset === 6n) return new Uint8Array();
        const payload = offset === 0n ? [65, 66, 67] : [68, 69, 70];
        window.set(payload);
        events.push(`yield:${payload[0]}`);
        return window;
      },
      async release(...args: Parameters<typeof core.release>) {
        window.fill(0); events.push("finally"); finalized();
        await core.release(...args);
      },
    });
    let enter!: () => void;
    let release!: () => void;
    const entered = new Promise<void>(resolve => { enter = resolve; });
    const released = new Promise<void>(resolve => { release = resolve; });
    const shell = new Shell({ fs: fs }).use(standardCommands());
    context.after(async () => { release(); await shell.dispose(); });
    const controller = new AbortController();
    const reason = new FsError("EIO", { message: "sink stopped" });
    let writes = 0;
    const execution = shell.exec("head -c -2 /work/input", {
      signal: controller.signal,
      stdout: { async write(bytes) {
        if (writes++ === 0) {
          assert.deepEqual([...bytes], [65]);
          enter();
          await released;
          if (action === "reject") throw reason;
          if (action === "accept") assert.deepEqual([...bytes], [65]);
        }
      } },
    });
    const outcome = action === "cancel" ? assert.rejects(execution, error => error === reason) : execution;
    await entered;
    assert.deepEqual(events, ["yield:65"]);
    if (action === "cancel") controller.abort(reason);
    release();
    await outcome;
    if (action !== "cancel") {
      const result = await execution;
      assert.equal(result.exitCode, action === "accept" ? 0 : 1);
      assert.equal(result.stderr, action === "accept" ? "" : "head: EIO: sink stopped '/work/input'\n");
      if (action === "accept") assert.deepEqual([...result.stdoutBytes], [65, 66, 67, 68]);
    }
    await finalization;
    assert.deepEqual(events, action === "accept"
      ? ["yield:65", "next", "yield:68", "next", "finally"]
      : ["yield:65", "finally"]);
  });
}

for (const reason of [false, 0]) {
  test(`head cancellation ${reason} drains asynchronous borrowed-source cleanup`, { timeout: 2000 }, async context => {
    const fs = await fixture({ input: "fixture" });
    let entered!: () => void;
    let cleaning!: () => void;
    let release!: () => void;
    const writing = new Promise<void>(resolve => { entered = resolve; });
    const cleanupStarted = new Promise<void>(resolve => { cleaning = resolve; });
    const cleanupReleased = new Promise<void>(resolve => { release = resolve; });
    const events: string[] = [];
    const core = { ...fs };
    assert.ok(core);
    Object.assign(fs, {
      ...core,
      async read() { return Uint8Array.of(65, 66, 67); },
      async release(...args: Parameters<typeof core.release>) {
        events.push("cleanup");
        cleaning();
        await cleanupReleased;
        await core.release(...args);
        events.push("closed");
      },
    });
    const shell = new Shell({ fs: fs }).use(standardCommands());
    context.after(async () => { release(); await shell.dispose(); });
    const controller = new AbortController();
    let settled = false;
    const execution = shell.exec("head -c -2 /work/input", {
      signal: controller.signal,
      stdout: { write() { entered(); return new Promise<void>(() => {}); } },
    });
    const outcome = assert.rejects(execution, error => Object.is(error, reason)).finally(() => { settled = true; });
    await writing;
    controller.abort(reason);
    await Promise.race([cleanupStarted, outcome.then(() => assert.fail("settled before cleanup"))]);
    await new Promise<void>(resolve => setImmediate(resolve));
    assert.equal(settled, false);
    assert.deepEqual(events, ["cleanup"]);
    release();
    await outcome;
    assert.deepEqual(events, ["cleanup", "closed"]);
  });
}

test("cat copies binary chunks, preserves missing final newlines and consumes stdin only once", async () => {
  const fs = await fixture({ before: "before\n", after: "after" });
  const result = await run("cat", ["before", "-", "after", "-"], { fs, stdin: chunks(new Uint8Array([0, 255, 10])) });
  assert.deepEqual(result.stdoutBytes, Buffer.concat([Buffer.from("before\n"), Buffer.from([0, 255, 10]), Buffer.from("after")]));
  assert.equal((await run("cat", ["missing", "after"], { fs })).stdout, "after");
  assert.equal((await run("cat", ["missing", "after"], { fs })).exitCode, 1);
});

test("cat numbering, blank squeezing and visible bytes survive chunk boundaries", async () => {
  assert.equal((await run("cat", ["-ns"], { stdin: chunks("a\n\n\nb\n") })).stdout, "     1\ta\n     2\t\n     3\tb\n");
  assert.equal((await run("cat", ["-bn"], { stdin: chunks("\na\n") })).stdout, "\n     1\ta\n");
  assert.equal((await run("cat", ["-A"], { stdin: chunks(new Uint8Array([0, 9, 127, 255, 10])) })).stdout, "^@^I^?M-^?$\n");
  const fs = await fixture({ first: "a", second: "b\n" });
  assert.equal((await run("cat", ["-n", "first", "second"], { fs })).stdout, "     1\tab\n");
});

for (const mode of ["missing", "denied", "cancelled", "same"] as const) {
  test(`cat checks ${mode} output identity before reading input`, async () => {
    const fs = await fixture({ input: "payload" });
    const core = { ...fs };
    assert.ok(core);
    const caller = new AbortController();
    const failure = new FsError(mode === "denied" ? "EACCES" : "ENOENT", { syscall: "stat", path: "/output" });
    if(mode==="same")await linkFusePath(fs, "/work/input", "/output");
    let reads = 0;
    Object.assign(fs, {
      ...core,
      async lookup(...args:Parameters<typeof core.lookup>){
        if(new TextDecoder().decode(args[1])==="output"&&mode!=="same"){
          if(mode==="cancelled")caller.abort(failure);
          throw failure;
        }
        return core.lookup(...args);
      },
      async open(...args: Parameters<typeof core.open>) { reads++; return core.open(...args); },
    });
    const stdout: Uint8Array[] = [], stderr: Uint8Array[] = [];
    const result = streamCommands().find(command => command.name === "cat")!.execute({
      command: "cat", args: ["input"], cwd: "/work", env: {}, fs: fs, signal: caller.signal,
      stdin: chunks(""), stdoutFile: { path: "/output" },
      stdout: { async write(bytes) { stdout.push(bytes.slice()); } },
      stderr: { async write(bytes) { stderr.push(bytes.slice()); } },
    });
    if (mode === "cancelled") await assert.rejects(async () => result, error => error === failure);
    else {
      assert.equal((await result).exitCode, mode === "missing" ? 0 : 1);
      assert.equal(Buffer.concat(stdout).toString(), mode === "missing" ? "payload" : "");
      if (mode === "same") assert.match(Buffer.concat(stderr).toString(), /input file is output file/u);
      if (mode === "denied") assert.match(Buffer.concat(stderr).toString(), /EACCES/u);
    }
    assert.equal(reads, mode === "missing" ? 1 : 0);
  });
}

test("head and tail support byte/line counts, origin counts, omission and unterminated lines", async () => {
  const stdin = "one\ntwo\nthree";
  assert.equal((await run("head", ["-n", "2"], { stdin: chunks(stdin) })).stdout, "one\ntwo\n");
  assert.equal((await run("head", ["-n", "-1"], { stdin: chunks(stdin) })).stdout, "one\ntwo\n");
  assert.equal((await run("head", ["-c", "3"], { stdin: chunks(stdin) })).stdout, "one");
  assert.equal((await run("head", ["-c", "-3"], { stdin: chunks(stdin, 5) })).stdout, "one\ntwo\nth");
  assert.equal((await run("tail", ["-n", "2"], { stdin: chunks(stdin) })).stdout, "two\nthree");
  assert.equal((await run("tail", ["-n", "+2"], { stdin: chunks(stdin, 6) })).stdout, "two\nthree");
  assert.equal((await run("tail", ["-c", "3"], { stdin: chunks(stdin, 4) })).stdout, "ree");
  assert.equal((await run("tail", ["-c", "+5"], { stdin: chunks(stdin, 4) })).stdout, "two\nthree");
  assert.equal((await run("tail", ["-n", "0"], { stdin })).stdout, "");
  assert.equal((await run("head", ["-n", "nope"], { stdin })).exitCode, 2);
});

test("tail preserves piped input and the stdin remainder after read", async t => {
  const shell = new Shell({ fs: (await fixture({ lines: "first\nsecond\nthird\n" })) }).use(agentCommands());
  t.after(() => shell.dispose());
  for (const args of ["", "-n 1", "-n1"]) {
    const result = await shell.exec(`printf 'a\\nb\\n' | tail ${args}`);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stdout, args ? "b\n" : "a\nb\n");
  }
  const result = await shell.exec("{ read -r first; tail -n 5; } < /work/lines");
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stdout, "second\nthird\n");
});

for (const pendingSecond of [false, true]) {
  test(`tail preserves synchronously read bytes with ${pendingSecond ? "pending" : "synchronous"} continuation`, async () => {
    const borrowed = Buffer.alloc(2);
    let index = 0;
    const read = () => {
      if (index === 2) {
        borrowed.fill(0);
        return { done: true as const, value: undefined };
      }
      borrowed.set([97 + index++, 10]);
      return { done: false as const, value: borrowed };
    };
    const iterator = {
      tryNextSync: () => pendingSecond && index === 1 ? undefined : read(),
      next: async () => read(),
    };
    const result = await run("tail", ["-n", "2"], {
      commands: streamCommands(), stdin: { [Symbol.asyncIterator]: () => iterator },
    });
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stdout, "a\nb\n");
  });
}

test("head and tail select NUL-delimited records without decoding bytes", async () => {
  const input = Buffer.from([255, 10, 0, 0, 128, 10, 0, 195, 169]);
  const fs = await fixture({ input, minimal: "a\0b\0" });
  for (const [command, expected] of [["head", "a\0"], ["tail", "b\0"]] as const) {
    const result = await run(command, ["-z", "-n1", "minimal"], { fs });
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stdout, expected);
    assert.equal(result.stderr, "");
  }
  for (const [command, count, start, end] of [
    ["head", "2", 0, 4], ["head", "+2", 0, 4], ["head", "-2", 0, 4],
    ["tail", "2", 4, 9], ["tail", "-2", 4, 9], ["tail", "+3", 4, 9],
    ["head", "0", 0, 0], ["head", "-0", 0, 9], ["tail", "0", 9, 9],
    ["tail", "+1", 0, 9], ["head", "10", 0, 9], ["tail", "10", 0, 9],
  ] as const) {
    for (const flag of ["-z", "--zero-terminated"]) {
      for (const file of [false, true]) {
        const result = await run(command, [flag, `-n${count}`, ...(file ? ["input"] : [])], { fs, stdin: chunks(input, 2) });
        assert.equal(result.exitCode, 0, `${command} ${flag} -n${count}: ${result.stderr}`);
        assert.equal(result.stderr, "");
        assert.deepEqual(result.stdoutBytes, input.subarray(start, end));
      }
    }
  }
  for (const command of ["head", "tail"] as const) {
    for (const stdin of ["", "\0", "\0\0", "a\0b\0", "a\nb"]) {
      const result = await run(command, ["-z"], { stdin: chunks(stdin) });
      assert.equal(result.exitCode, 0, result.stderr);
      assert.equal(result.stdout, stdin);
    }
    for (const count of ["2", "+2", "-2"]) {
      const args = [`-c${count}`];
      const ordinary = await run(command, args, { stdin: chunks(input) });
      const zero = await run(command, ["-z", ...args], { stdin: chunks(input) });
      assert.equal(zero.exitCode, 0, zero.stderr);
      assert.deepEqual(zero.stdoutBytes, ordinary.stdoutBytes);
    }
  }
});

test("NUL record selection preserves headers, early completion and shell pipelines", async () => {
  let produced = 0;
  const source = (async function* () { produced++; yield Buffer.from("a\nb\0"); produced++; yield Buffer.from("c\0"); })();
  const first = await run("head", ["-zqn1"], { stdin: source });
  assert.equal(first.exitCode, 0, first.stderr);
  assert.equal(first.stdout, "a\nb\0");
  assert.equal(produced, 1);
  const fs = await fixture({ first: "a\0b\0", second: "c\0d\0" });
  assert.equal((await run("head", ["-zn1", "first", "second"], { fs })).stdout, "==> first <==\na\0\n==> second <==\nc\0");
  assert.equal((await run("tail", ["-zqn1", "first", "second"], { fs })).stdout, "b\0d\0");
  const shell = new Shell({ fs: fs, cwd: "/work" });
  shell.use(standardCommands());
  const result = await shell.exec("cat first second | head -z -n3 | tail --zero-terminated -n1 > selected");
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stderr, "");
  assert.deepEqual(await readFuseFile(fs, "/work/selected"), new TextEncoder().encode("c\0"));
});

test("head stops reading when satisfied and multiple input headers are controllable", async () => {
  let reads = 0;
  const source = (async function* () { reads++; yield Buffer.from("first\n"); reads++; yield Buffer.from("second\n"); })();
  assert.equal((await run("head", ["-n", "1"], { stdin: source })).stdout, "first\n");
  assert.equal(reads, 1);
  const fs = await fixture({ first: "one\n", second: "two\n" });
  assert.equal((await run("head", ["first", "second"], { fs })).stdout, "==> first <==\none\n\n==> second <==\ntwo\n");
  assert.equal((await run("tail", ["-q", "first", "second"], { fs })).stdout, "one\ntwo\n");
});

test("head and tail preserve directory headers and statuses in shell scripts", async () => {
  const shell = new Shell({ fs: (await fixture()), cwd: "/work" }).use(agentCommands());
  const result = await shell.exec("mkdir d; printf 'a\\n' > f; head -n1 f d f 2>/dev/null; echo \"rc=$?\"; tail -n1 f d 2>/dev/null; echo \"rc=$?\"");
  assert.equal(result.stdout, "==> f <==\na\n\n==> d <==\n\n==> f <==\na\nrc=1\n==> f <==\na\n\n==> d <==\nrc=1\n");
  assert.equal(result.stderr, "");
  assert.equal(result.exitCode, 0);
});

for (const command of ["head", "tail"]) {
  test(`${command} preserves directory header ordering and quiet/verbose modes`, async () => {
    const fs = await fixture({ f: "a\n" });
    await mkdirFusePath(fs, "/work/d");
    for (const [args, expected] of [
      [["-n1", "d", "f", "d"], "==> d <==\n\n==> f <==\na\n\n==> d <==\n"],
      [["-c2", "f", "d"], "==> f <==\na\n\n==> d <==\n"],
      [["-v", "d"], "==> d <==\n"],
      [["-q", "f", "d", "f"], "a\na\n"],
      [["d"], ""],
    ] as const) {
      const result = await run(command, args, { fs });
      assert.equal(result.stdout, expected);
      assert.equal(result.exitCode, 1);
      assert.ok(result.stderr.includes("EISDIR"), result.stderr);
    }
  });

  test(`${command} omits headers for missing or unreadable operands`, async () => {
    const fs = await fixture({ f: "a\n", denied: "private\n" });
    await setattrFusePath(fs, "/work/denied", {mode:0});
    const result = await run(command, ["missing", "denied", "f"], { fs });
    assert.equal(result.stdout, "==> f <==\na\n");
    assert.equal(result.exitCode, 1);
    assert.ok(result.stderr.includes("ENOENT"), result.stderr);
    assert.ok(result.stderr.includes("EACCES"), result.stderr);
  });
}

test("wc reads NUL-delimited filenames from asynchronous stdin", async () => {
  const fs = await fixture({ "first file": "one\n", second: "two\nthree\n" });
  const result = await run("wc", ["-l", "--total=only", "--files0-from=-"], {
    fs, stdin: chunks("first file\0second\0", 3), commands: streamCommands(),
  });
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stdout, "3\n");
  assert.equal(result.stderr, "");
});

test("wc tracks words across chunks and distinguishes bytes, UTF-8 characters and newlines", async () => {
  const result = await run("wc", ["-lwcm"], { stdin: chunks("héllo  world\nlast") });
  assert.equal(result.stdout, "      1       3      17      18\n");
  assert.equal((await run("wc", ["-c"], { stdin: new Uint8Array([0, 255, 1]) })).stdout, "3\n");
  const fs = await fixture({ first: "a\n", second: "b\nc\n" });
  assert.equal((await run("wc", ["-l", "first", "second"], { fs })).stdout, "1 first\n2 second\n3 total\n");
});

test("C and POSIX wc ignore nonprinting spans like Linux GNU wc", async () => {
  const cases: [string | Uint8Array, number, number][] = [
    [Uint8Array.of(0, 32, 0), 0, 0], [Uint8Array.of(1, 32, 2), 0, 0],
    [Uint8Array.of(127, 32, 27), 0, 0], [Uint8Array.of(255, 32, 254, 10), 0, 0],
    ["é 😀\n", 0, 0], [Uint8Array.of(0, 97, 32, 1), 1, 1],
    [Uint8Array.of(97, 0, 98, 127, 99, 255, 100, 160, 101), 1, 1],
    ["!\t~\nword\vnext\flast\rend", 6, 6],
    [Uint8Array.from({ length: 256 }, (_, byte) => byte), 1, 1],
    [Uint8Array.from({ length: 512 }, (_, index) => index % 2 ? 32 : index / 2), 94, 94],
    [Uint8Array.of(97, 160, 98), 1, 1], [Uint8Array.of(97, 0, 98), 1, 1],
  ];
  for (const locale of ["C", "POSIX"]) {
    for (const posix of [false, true]) {
      const env = { LC_ALL: locale, ...(posix ? { POSIXLY_CORRECT: "1" } : {}) };
      for (const [data, defaultCount, posixCount] of cases) {
        for (const width of [1, 2, 17]) {
          const result = await run("wc", ["-w"], { stdin: chunks(data, width), env });
          assert.equal(result.stdout, `${posix ? posixCount : defaultCount}\n`, `${locale}: ${JSON.stringify(data)}`);
          assert.equal(result.exitCode, 0);
          assert.equal(result.stderr, "");
        }
      }
    }
  }
  assert.equal((await run("wc", ["-w"], { stdin: chunks(Uint8Array.of(97, 160, 98)), env: { LC_ALL: "C", POSIXLY_CORRECT: "" } })).stdout, "1\n");
  assert.equal((await run("wc", ["-w"], { stdin: chunks("é 😀\n"), env: { LC_ALL: "C.UTF-8" } })).stdout, "2\n");
});

test("UTF-8 wc ignores controls and invalid bytes while preserving GNU extra spaces", async () => {
  for (const posix of [false, true]) {
    const env = { LC_ALL: "C.UTF-8", ...(posix ? { POSIXLY_CORRECT: "" } : {}) };
    for (const width of [1, 2, 17]) {
      for (const data of [Uint8Array.of(0, 32, 1), Uint8Array.of(255, 32, 254), "\u0080 \u009f"]) {
        assert.equal((await run("wc", ["-w"], { stdin: chunks(data, width), env })).stdout, "0\n");
      }
      assert.equal((await run("wc", ["-w"], { stdin: chunks("a\u2060b", width), env })).stdout, `${posix ? 1 : 2}\n`);
    }
  }
  for (const env of [{ LANG: "C" }, { LANG: "C.UTF-8", LC_CTYPE: "POSIX" }, { LANG: "C", LC_CTYPE: "C.UTF-8", LC_ALL: "C" }]) {
    assert.equal((await run("wc", ["-w"], { stdin: chunks("é 😀"), env })).stdout, "0\n");
  }
});

test("agent wc ignores control-only spans in files, redirections and pipelines", async () => {
  const fs = await fixture({ input: Uint8Array.of(0, 32, 0), ascii: Uint8Array.of(1, 32, 2) });
  const shell = new Shell({ fs: fs, cwd: "/work", env: { LC_ALL: "C" } }).use(agentCommands());
  for (const [command, expected] of [
    ["wc -w input", "0 input\n"],
    ["wc -w < ascii", "0\n"],
    ["cat input | wc -w", "0\n"],
    ["wc -w input ascii", "0 input\n0 ascii\n0 total\n"],
  ] as const) {
    const result = await shell.exec(command);
    assert.equal(result.stdout, expected);
    assert.equal(result.exitCode, 0);
    assert.equal(result.stderr, "");
  }
});

test("wc GNU extra whitespace depends on POSIXLY_CORRECT presence", async () => {
  for (const separator of ["\u00a0", "\u2007", "\u202f", "\u2060", " ", "\u2003"]) {
    for (const posix of [undefined, "", "1", "yes"]) {
      const env = { LC_ALL: "C.UTF-8", ...(posix === undefined ? {} : { POSIXLY_CORRECT: posix }) };
      const count = posix === undefined || separator === " " || separator === "\u2003" ? 3 : 2;
      const data = `orange${separator}pear apple\n`;
      for (const width of [1, 2, 7]) {
        const result = await run("wc", ["--words"], { stdin: chunks(data, width), env });
        assert.equal(result.exitCode, 0);
        assert.equal(result.stderr, "");
        assert.equal(result.stdout, `${count}\n`, JSON.stringify({ separator, posix, width }));
      }
      const fs = await fixture({ input: data });
      const shell = new Shell({ fs: fs, cwd: "/work", env }).use(agentCommands());
      try {
        for (const command of ["wc --words input > counts; cat counts", "cat input | wc --words"]) {
          const result = await shell.exec(command);
          assert.equal(result.exitCode, 0);
          assert.equal(result.stderr, "");
          assert.equal(result.stdout, `${count}${command.startsWith("wc") ? " input" : ""}\n`);
        }
      } finally { await shell.dispose(); }
    }
  }
  for (const locale of ["C", "POSIX"]) {
    for (const posix of [undefined, "", "yes"]) {
      for (const separator of [Uint8Array.of(0xa0), new TextEncoder().encode("\u00a0"), Uint8Array.of(0x85), Uint8Array.of(32)]) {
        const data = Buffer.concat([Buffer.from("lemon"), separator, Buffer.from("lime berry\n")]);
        const env = { LC_ALL: locale, ...(posix === undefined ? {} : { POSIXLY_CORRECT: posix }) };
        const count = separator[0] === 32 ? 3 : 2;
        const result = await run("wc", ["-w"], { stdin: chunks(data, 1), env });
        assert.equal(result.exitCode, 0);
        assert.equal(result.stderr, "");
        assert.equal(result.stdout, `${count}\n`);
      }
    }
  }
});

test("wc accepts both maximum-line-length options for virtual files", async () => {
  const fs = await fixture({ input: "abc\n" });
  for (const option of ["-L", "--max-line-length"]) {
    const result = await run("wc", [option, "input"], { fs: fs, env: { LC_ALL: "C" } });
    assert.equal(result.exitCode, 0);
    assert.equal(result.stdout, "3 input\n");
    assert.equal(result.stderr, "");
  }
});

test("wc measures display columns across byte chunks and line resets", async () => {
  const cases: [string | Uint8Array, number, number][] = [
    ["", 0, 0], ["\n\n", 0, 0], ["a\tb\n123456789", 9, 9],
    ["\t\t!", 17, 17], ["abc\rxy\n", 3, 3], ["abc\fxy\n", 3, 3],
    ["abc\vxy\n", 5, 5], ["abc\bxy\n", 5, 5],
    [Uint8Array.of(97, 0, 98, 27, 99, 127, 100, 255, 101, 10), 5, 5],
    ["界e\u0301😀\n", 1, 5], ["界\t!", 9, 9],
    ["a\u200db\ufe0f", 2, 2], [Uint8Array.of(97, 0xe2, 0x82), 1, 1],
  ];
  for (const [data, cWidth, utf8Width] of cases) {
    for (const [locale, expected] of [["C", cWidth], ["C.UTF-8", utf8Width]] as const) {
      for (const width of [1, 2, 17]) {
        const result = await run("wc", ["-L"], { stdin: chunks(data, width), env: { LC_ALL: locale } });
        assert.equal(result.exitCode, 0);
        assert.equal(result.stdout, `${expected}\n`, `${locale}: ${JSON.stringify(data)}`);
        assert.equal(result.stderr, "");
      }
    }
  }
});

test("wc maximum totals use the longest file and follow the normal count columns", async () => {
  const fs = await fixture({ first: "abc\n", second: "longer\n" });
  assert.equal((await run("wc", ["-L", "first", "second"], { fs })).stdout, " 3 first\n 6 second\n 6 total\n");
  assert.equal((await run("wc", ["-Llwcm", "first", "second"], { fs })).stdout,
    " 1  1  4  4  3 first\n 1  1  7  7  6 second\n 2  2 11 11  6 total\n");
});

test("agent wc maximum line lengths compose with pipelines and virtual redirections", async () => {
  const fs = await fixture({ input: "abc\n" });
  const shell = new Shell({ fs: fs, cwd: "/work", env: { LC_ALL: "C" } }).use(agentCommands());
  for (const [command, expected] of [
    ["wc -L input", "3 input\n"],
    ["wc --max-line-length < input", "3\n"],
    ["printf 'a\\tb\\n' | wc -L > result; cat result", "9\n"],
    ["wc -L missing input", "3 input\n3 total\n"],
  ] as const) {
    const result = await shell.exec(command);
    assert.equal(result.stdout, expected);
    assert.equal(result.exitCode, command.includes("missing") ? 1 : 0);
    if (!command.includes("missing")) assert.equal(result.stderr, "");
  }
});

test("tee streams to stdout and multiple virtual files, supports append, and continues after file errors", async () => {
  const fs = await fixture({ existing: "old" });
  const result = await run("tee", ["existing", "new", "missing/child"], { fs, stdin: chunks(new Uint8Array([0, 255, 10])) });
  assert.equal(result.exitCode, 1);
  assert.deepEqual(result.stdoutBytes, Buffer.from([0, 255, 10]));
  assert.deepEqual(await readFuseFile(fs, "/work/existing"), new Uint8Array([0, 255, 10]));
  assert.deepEqual(await readFuseFile(fs, "/work/new"), new Uint8Array([0, 255, 10]));
  assert.equal((await run("tee", ["-a", "new"], { fs, stdin: "tail" })).exitCode, 0);
  assert.deepEqual(await readFuseFile(fs, "/work/new"), new Uint8Array([0, 255, 10, 116, 97, 105, 108]));
});

test("tee streams binary chunks through native writes to multiple targets", async () => {
  const fs=await fixture({existing:"original"}),core = { ...fs };
  const targets=new Set<unknown>();let writes=0;
  Object.assign(fs, {...core,async write(...args:Parameters<NonNullable<typeof core.write>>){targets.add(args[0]);writes++;return core.write!(...args);}});
  const payload=Uint8Array.of(0xe2,0x82,0xac,0,0xff,0x41);
  const result=await run("tee",["existing","second"],{fs,stdin:chunks(payload,2)});
  assert.equal(result.exitCode,0,result.stderr);assert.deepEqual(result.stdoutBytes,Buffer.from(payload));
  assert.deepEqual(await readFuseFile(fs, "/work/existing"),payload);assert.deepEqual(await readFuseFile(fs, "/work/second"),payload);
  assert.equal(targets.size,2);assert.ok(writes>=2);
});

test("tee append uses native atomic append without positioned writes", async()=>{
  const fs=await fixture({existing:Uint8Array.of(255,0)}),core = { ...fs };let appends=0;
  Object.assign(fs, {...core,async write(){throw new Error("positioned append");},async append(...args:Parameters<NonNullable<typeof core.append>>){appends++;return core.append!(...args);}});
  const result=await run("tee",["-a","existing"],{fs,stdin:chunks(Uint8Array.of(0xe2,0x82,0xac),1)});
  assert.equal(result.exitCode,0,result.stderr);assert.deepEqual(await readFuseFile(fs, "/work/existing"),Uint8Array.of(255,0,0xe2,0x82,0xac));assert.ok(appends>0);
});

for(const append of [false,true])test(`tee preserves existing bytes when native mutation is absent, append=${append}`,async()=>{
  const fs=await fixture({existing:"original"}),core = { ...fs };
  const {write:ignoredWrite,append:ignoredAppend,...readOnly}=core;
  const result=await run("tee",[...(append?["-a"]:[]),"existing"],{fs:readOnly,stdin:"replacement"});
  assert.equal(result.exitCode,1);assert.equal(result.stdout,"replacement");assert.match(result.stderr,/ENOTSUP/);
  assert.equal(Buffer.from(await readFuseFile(fs, "/work/existing")).toString(),"original");
});

test("tee does not retry after a native writer accepts a prefix",async()=>{
  const fs=await fixture({existing:"original"}),core = { ...fs };let writes=0;
  Object.assign(fs, {...core,async write(...args:Parameters<NonNullable<typeof core.write>>){if(writes++)throw new FsError("ENOTSUP");return core.write!(...args);}});
  const result=await run("tee",["existing"],{fs,stdin:chunks("replacement",2)});
  assert.equal(result.exitCode,1);assert.equal(result.stdout,"replacement");assert.match(result.stderr,/ENOTSUP/);assert.equal(writes,2);
  assert.equal(Buffer.from(await readFuseFile(fs, "/work/existing")).toString(),"re");
});

test("tee reports native size failures while continuing stdout",async()=>{
  const fs=await fixture(),core = { ...fs };let size=0;
  Object.assign(fs, {...core,async write(...args:Parameters<NonNullable<typeof core.write>>){size+=args[3].length;if(size>3)throw new FsError("EFBIG");return core.write!(...args);}});
  const payload=Uint8Array.of(0,1,2,3,4,5),result=await run("tee",["limited"],{fs,stdin:chunks(payload,2)});
  assert.equal(result.exitCode,1);assert.deepEqual(result.stdoutBytes,Buffer.from(payload));assert.match(result.stderr,/EFBIG/);assert.deepEqual(await readFuseFile(fs, "/work/limited"),Uint8Array.of(0,1));
});

test("tee applies backpressure when a native write pauses",async()=>{
  const fs=await fixture(),core = { ...fs };let release!:()=>void,started!:()=>void,produced=0;
  const gate=new Promise<void>(resolve=>{release=resolve;}),firstWrite=new Promise<void>(resolve=>{started=resolve;});
  Object.assign(fs, {...core,async write(...args:Parameters<NonNullable<typeof core.write>>){started();await gate;return core.write!(...args);}});
  const stdin=(async function*(){for(let index=0;index<20;index++){produced++;yield new Uint8Array(32*1024).fill(index);}})();
  const pending=run("tee",["paused"],{fs,stdin});
  try{await firstWrite;await new Promise<void>(resolve=>setImmediate(resolve));assert.ok(produced<20);}
  finally{release();}
  const result=await pending;assert.equal(result.exitCode,0,result.stderr);assert.equal((await statFusePath(fs, "/work/paused")).size, BigInt(20*32*1024));
});

test("tee propagates cancellation to native writes and releases input and handles",async()=>{
  const fs=await fixture(),core = { ...fs },controller=new AbortController(),reason=new Error("cancel tee stream");
  let adapterSignal:AbortSignal|undefined,released=false,closes=0;
  Object.assign(fs, {...core,async write(...args:Parameters<NonNullable<typeof core.write>>){adapterSignal=args[4]?.signal;return core.write!(...args);},async release(...args:Parameters<typeof core.release>){closes++;await core.release(...args);}});
  const stdin=(async function*(){try{yield Uint8Array.of(1,2);await new Promise<never>((ignoredResolve,reject)=>controller.signal.addEventListener("abort",()=>reject(controller.signal.reason),{once:true}));}finally{released=true;}})();
  const pending=run("tee",["target"],{fs,stdin,signal:controller.signal});
  await new Promise<void>(resolve=>setImmediate(resolve));controller.abort(reason);
  await assert.rejects(pending,error=>error===reason);assert.equal(adapterSignal?.reason,reason);assert.equal(released,true);assert.equal(closes,1);
});

for (const option of ["-t", "--truncate-set1"]) {
  test(`tr ${option} truncates translation sets before mapping`, async () => {
    for (const [args, stdin, expected] of [
      [[option, "abc", "X"], "abc\n", "Xbc\n"],
      [[option, "abc", ""], "abc", "abc"],
      [[option, "ab", "XYZ"], "abc", "XYc"],
      [[option, "a-c", "X"], "abc", "Xbc"],
      [[option, "-c", "b", "X"], "\0abc", "Xabc"],
      [[option, "-s", "abc", "X"], "aaabbcc", "Xbbcc"],
      [[option, "-d", "abc"], "abcd", "d"],
      [[option, "-ds", "a", "b"], "abbbc", "bc"],
    ] as const) {
      const result = await run("tr", [...args], { stdin: chunks(stdin) });
      assert.equal(result.exitCode, 0, result.stderr);
      assert.equal(result.stdout, expected);
    }
  });
}

for (const [first, second, stdin, expected] of [
  ["\\-", "X", "a\\-b\n", "a\\Xb\n"],
  ["a\\-z", "123", "a-z\n", "123\n"],
  ["\\c", "X", "abc\n", "abX\n"],
  ["a", "\\c", "a\n", "c\n"],
  ["\\[\\z", "XY", "[z\\", "XY\\"],
  ["[:", "XY", "[:a\n", "XYa\n"],
  ["[:]", "XYZ", "[:]a\n", "XYZa\n"],
  ["[=a=]", "X", "[=a]\n", "[=X]\n"],
  ["[=\\c=]", "X", "abc\n", "abX\n"],
  ["a-c", "[X*]", "abc\n", "XXX\n"],
  ["a-d", "[X*2]YZ", "abcd", "XXYZ"],
  ["a-d", "[X*02]YZ", "abcd", "XXYZ"],
  ["a-d", "Y[X*]Z", "abcd", "YXXZ"],
  ["a-c", "[\\c*3]", "abc", "ccc"],
  ["\\a\\b\\f\\n\\r\\t\\v\\\\", "12345678", "\x07\b\f\n\r\t\v\\", "12345678"],
  ["\\141-\\143", "XYZ", "abc", "XYZ"],
  ["\\x61\\142", "1234", "x61b", "1234"],
  ["\\501", "XY", "(1", "XY"],
  ["[a*2]b", "123", "ab", "23"],
  ["\\1z", "XY", "\x01z", "XY"],
] as const) {
  test(`tr parses ${JSON.stringify(first)} to ${JSON.stringify(second)}`, async () => {
    const result = await run("tr", [first, second], { stdin: chunks(stdin) });
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stdout, expected);
  });
}

test("tr translates, deletes, squeezes and complements byte sets across chunks", async () => {
  assert.equal((await run("tr", ["a-z", "A-Z"], { stdin: chunks("one two\n") })).stdout, "ONE TWO\n");
  assert.equal((await run("tr", ["-s", "[:space:]", " "], { stdin: chunks("a \t\n b") })).stdout, "a b");
  assert.equal((await run("tr", ["-d", "[:digit:]"], { stdin: chunks("a1b2") })).stdout, "ab");
  assert.equal((await run("tr", ["-cd", "[:digit:]"], { stdin: chunks("a1b2\n") })).stdout, "12");
  assert.equal((await run("tr", ["-ds", "x", "a"], { stdin: chunks("aaxaa") })).stdout, "a");
  assert.equal((await run("tr", ["abc", "x"], { stdin: "abc" })).stdout, "xxx");
  assert.deepEqual((await run("tr", ["\\000", "\\377"], { stdin: new Uint8Array([0, 1]) })).stdoutBytes, Buffer.from([255, 1]));
  assert.equal((await run("tr", ["z-a", "x"])).exitCode, 2);
  assert.equal((await run("tr", ["a", ""])).exitCode, 2);
});

test("streams match GNU tr escape/repeat rules, cat -E CRLF, tee --output-error=exit on open failure, and wc directory rows", async () => {
  assert.equal((await run("tr", ["\\x41", "B"], { stdin: "Ax41\n" })).stdout, "ABBB\n");
  assert.equal((await run("tr", ["[a*2]b", "123"], { stdin: "ab\n" })).stdout, "23\n");
  const badDs = await run("tr", ["-ds", "a", "[b*]"], { stdin: "abbba\n" });
  assert.notEqual(badDs.exitCode, 0);
  assert.match(badDs.stderr, /the \[c\*\] construct may appear in string2 only when translating/u);

  assert.equal((await run("cat", ["-E"], { stdin: chunks("a\r\nb\rc\n", 1) })).stdout, "a^M$\nb\rc$\n");

  const roFs = await fixture({ "/dir/file": "seed" });
  const teeExit = await run("tee", ["--output-error=exit", "/missing/out"], { fs: roFs, stdin: "hello\n" });
  assert.equal(teeExit.exitCode, 1);
  assert.equal(teeExit.stdout, "");

  const wcDir = await run("wc", ["/dir"], { fs: roFs });
  assert.equal(wcDir.exitCode, 1);
  assert.equal(wcDir.stdout, "      0       0       0 /dir\n");
  assert.match(wcDir.stderr, /EISDIR/u);
});

for (const [script, expected] of [
  ["seq 3 | head -n 9223372036854775807", "1\n2\n3\n"],
  ["seq 3 | tail -n 99999999999999999999999", "1\n2\n3\n"],
  ["seq 3 | head -c 1E | wc -c", "6\n"],
]) {
  test(`oversized stream count: ${script}`, async () => {
    const shell = new Shell({ fs: (await fixture()), cwd: "/work" }).use(agentCommands());
    const result = await shell.exec(`set -o pipefail; ${script}`);
    assert.equal(result.stdout, expected);
    assert.equal(result.stderr, "");
    assert.equal(result.exitCode, 0);
  });
}

test("head and tail preserve signed oversized counts and validate suffixes", async () => {
  const stdin = "one\ntwo\nthree\n";
  for (const command of ["head", "tail"]) {
    for (const unit of ["-n", "-c"]) {
      for (const count of ["9007199254740991", "9007199254740992", "1E", "1ZB", "1YiB", "1R", "1Q"]) {
        for (const sign of ["", "+", "-"]) {
          const result = await run(command, [unit, sign + count], { stdin });
          assert.equal(result.exitCode, 0, `${command} ${unit} ${sign}${count}`);
          assert.equal(result.stderr, "");
          assert.equal(result.stdout, command === "head" && sign === "-" || command === "tail" && sign === "+" ? "" : stdin);
        }
      }
      const invalid = await run(command, [unit, "99999999999999999999999EBB"], { stdin });
      assert.equal(invalid.exitCode, 2);
      assert.match(invalid.stderr, /invalid number/u);
    }
  }
});

test("head and tail apply last-wins for -n/-c and -v/-q, unit-only multipliers, obsolete -NUM[cbkmqv], and non-first +NUM operands", async () => {
  const fs = await fixture({ "/work/f1": "hello\nworld\n", "/work/+2": "alpha\nbeta\n" });
  assert.equal((await run("head", ["-n", "1", "-c", "3", "f1"], { fs })).stdout, "hel");
  assert.equal((await run("head", ["-c", "3", "-n", "1", "f1"], { fs })).stdout, "hello\n");
  assert.equal((await run("tail", ["-n", "1", "-c", "3", "f1"], { fs })).stdout, "ld\n");
  assert.equal((await run("head", ["-v", "-q", "-n", "1", "f1", "+2"], { fs })).stdout, "hello\nalpha\n");
  assert.equal((await run("head", ["-q", "-v", "-n", "1", "f1"], { fs })).stdout, "==> f1 <==\nhello\n");
  assert.equal((await run("head", ["-c", "K", "f1"], { fs })).stdout, "hello\nworld\n");
  assert.equal((await run("tail", ["-c", "K", "f1"], { fs })).stdout, "hello\nworld\n");
  assert.equal((await run("head", ["-3c", "f1"], { fs })).stdout, "hel");
  assert.equal((await run("tail", ["-3c", "f1"], { fs })).stdout, "ld\n");
  assert.equal((await run("tail", ["+2c", "f1"], { fs })).stdout, "ello\nworld\n");
  assert.equal((await run("head", ["-3q", "f1", "+2"], { fs })).stdout, "hello\nworld\nalpha\nbeta\n");
  assert.equal((await run("tail", ["-n", "1", "+2"], { fs })).stdout, "beta\n");
  assert.equal((await run("tail", ["-q", "f1", "+2"], { fs })).stdout, "hello\nworld\nalpha\nbeta\n");
});

test("tr SET2 class alignment, trailing backslash, and wc --total modes", async () => {
  assert.equal((await run("tr", ["a\\", "bc"], { stdin: "a\\" })).stdout, "bc");
  const badClass = await run("tr", ["a-c", "[:digit:]"], { stdin: "abc" });
  assert.equal(badClass.exitCode, 1);
  assert.match(badClass.stderr, /only character classes that may appear in string2/u);
  const misaligned = await run("tr", ["a", "[:lower:]"], { stdin: "a" });
  assert.equal(misaligned.exitCode, 1);
  assert.match(misaligned.stderr, /misaligned \[:upper:\] and\/or \[:lower:\] construct/u);
  assert.equal((await run("wc", ["-l", "--total=always"], { stdin: "a\n" })).stdout, "1\n1 total\n");
  assert.equal((await run("wc", ["-l", "--total=only"], { stdin: "a\nb\n" })).stdout, "2\n");
  assert.equal((await run("wc", ["--total=only"], { stdin: "a\nb\n" })).stdout, "2 2 4\n");
});

test("head completes a large producer-head-consumer pipeline", { timeout: 5000 }, async context => {
  const shell = new Shell({ fs: (await fixture()), cwd: "/work" }).use(agentCommands());
  context.after(() => shell.dispose());
  const result = await shell.exec("seq 300000 | head -n 150000 | wc -l", { signal: context.signal });
  assert.deepEqual([result.stdout, result.stderr, result.exitCode], ["150000\n", "", 0]);
});

for (const [args, text, prefix] of [
  ["-n 1", "line1\nline2\n", "line1\n"],
  ["-c 3", "abcdef", "abc"],
  ["-z -n 1", "one\0two\0", "one\0"],
  ["-n 0", "unchanged\n", ""],
  ["-n 2", "one\ntwo\nthree\n", "one\ntwo\n"],
  ["-n 1", "unterminated", "unterminated"],
  ["-n 1", "x".repeat(70000) + "\ntail\n", "x".repeat(70000) + "\n"],
] as const) {
  for (const redirected of [false, true]) {
    test(`head ${args} preserves shared stdin (${redirected ? "file" : "stream"})`, async () => {
      const fs = await fixture({ input: text });
      const shell = new Shell({ fs: fs, cwd: "/work" }).use(standardCommands());
      try {
        const result = await shell.exec(`{ head ${args}; printf '|'; cat; }${redirected ? " < input" : ""}`,
          redirected ? {} : { stdin: chunks(text, text.length > 1000 ? 16384 : 4) });
        assert.equal(result.exitCode, 0, result.stderr);
        assert.equal(result.stdout, prefix + "|" + text.slice(prefix.length));
      } finally { await shell.dispose(); }
    });
  }
}

test("pipeline stage writeSync returns boolean and avoids duplicate output or EPIPE", async () => {
  const fs = await fixture({
    "/work/a.txt": "alpha\n",
    "/work/b.txt": "beta\n",
    "/work/rows.jsonl": "{\"v\":10}\n{\"v\":20}\n{\"v\":30}\n",
  });
  const shell = new Shell({ fs: fs, cwd: "/work" }).use(agentCommands());
  try {
    const rgSort = await shell.exec("rg --files /work | sort");
    assert.equal(rgSort.exitCode, 0, rgSort.stderr);
    assert.equal(rgSort.stdout, "/work/a.txt\n/work/b.txt\n/work/rows.jsonl\n");

    const jqCount = await shell.exec("jq -c 'select(.v >= 20)' /work/rows.jsonl | wc -l | tr -d ' '");
    assert.equal(jqCount.exitCode, 0, jqCount.stderr);
    assert.equal(jqCount.stdout, "2\n");
  } finally {
    await shell.dispose();
  }
});
