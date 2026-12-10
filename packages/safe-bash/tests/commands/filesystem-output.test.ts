import { createMountFuseFileSystem, readFuseFile, statFusePath, type FuseFileHandle, type FuseFileSystem, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import assert from "node:assert/strict";
import { test } from "node:test";
import { agentCommands } from "../../src/index.js";
import { FsError, type ByteSource } from "../../src/contracts/index.js";

import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { createReadOnlyFuseFileSystem } from "../../src/fs/readonly/index.js";
import { networkCommands } from "../../src/commands/network/index.js";
import { Shell, ShellLimitError } from "../../src/shell/index.js";

const routes = [
  { name: ">", command: "curl https://example.invalid/body > /out", append: false },
  { name: ">>", command: "curl https://example.invalid/body >> /out", append: true },
  { name: "tee", command: "curl https://example.invalid/body | tee /out", append: false },
  { name: "tee -a", command: "curl https://example.invalid/body | tee -a /out", append: true },
  { name: "curl -o", command: "curl -o /out https://example.invalid/body", append: false },
] as const;
const original = new TextEncoder().encode("original");

function fixture(chunks: readonly Uint8Array[], options: {
  readOnly?: boolean;
  failWrite?: "ENOTSUP" | "ENOSPC";
  appendOnly?: boolean;
  noAppend?: boolean;
  maxOutputBytes?: number;
  maxWallClockMs?: number;
  body?: (signal: AbortSignal) => ByteSource;
} = {}) {
  const backing = createMemoryFuseFileSystem();
  const native = options.readOnly ? createReadOnlyFuseFileSystem(backing) : backing;
  const handles = new Set<FuseFileHandle>();
  const state = { opens: 0, writes: 0, appends: 0, produced: 0, disposed: 0 };
  const fs: FuseFileSystem = {
    ...native,
    async open(ino, request) {
      const fh = await native.open(ino, request);
      handles.add(fh); state.opens++;
      return fh;
    },
    ...(native.create ? { async create(parent, name, request) {
      const entry = await native.create!(parent, name, request);
      handles.add(entry.fh); state.opens++;
      return entry;
    } } satisfies Partial<FuseFileSystem> : {}),
    async release(ino, fh) {
      assert.ok(handles.delete(fh), "each acquired handle is released once");
      await native.release(ino, fh);
    },
    ...(native.write ? { async write(ino, fh, offset, bytes, request) {
      state.writes++;
      assert.ok(handles.has(fh));
      if (options.failWrite) throw new FsError(options.failWrite);
      return native.write!(ino, fh, offset, bytes, request);
    } } satisfies Partial<FuseFileSystem> : {}),
    ...(native.append ? { async append(ino, fh, bytes, request) {
      state.appends++;
      assert.ok(handles.has(fh));
      if (options.failWrite) throw new FsError(options.failWrite);
      return native.append!(ino, fh, bytes, request);
    } } satisfies Partial<FuseFileSystem> : {}),
  };
  if (options.appendOnly) delete fs.write;
  if (options.noAppend) delete fs.append;
  const shell = new Shell({ fs, limits: {
    ...(options.maxWallClockMs === undefined ? {} : { maxWallClockMs: options.maxWallClockMs }),
    ...(options.maxOutputBytes === undefined ? {} : { maxOutputBytes: options.maxOutputBytes }),
  } }).use(agentCommands()).use(networkCommands({
    authorize: () => true,
    transport: async request => ({
      status: 200, statusText: "OK", headers: [],
      body: options.body?.(request.signal) ?? (async function* () { for (const chunk of chunks) { state.produced++; yield chunk; } })(),
      async dispose() { state.disposed++; },
    }),
  }));
  return { backing, fs, handles, state, shell };
}

for (const route of routes) {
  for (const [name, chunks] of [
    ["split UTF8", [Uint8Array.of(0xc3), Uint8Array.of(0xa9)]],
    ["binary", [Uint8Array.of(0, 255, 128), Uint8Array.of(195, 0, 13, 10)]],
    ["empty", []],
  ] as const) test(`${route.name}: retained native stream ${name}`, async () => {
    const { backing, shell, handles, state } = fixture(chunks);
    await writeFuseFile(backing, "/out", original);
    try {
      const result = await shell.exec(route.command);
      assert.equal(result.exitCode, 0, result.stderr);
      assert.deepEqual(await readFuseFile(backing, "/out"), new Uint8Array(Buffer.concat([...(route.append ? [original] : []), ...chunks])));
      assert.equal(state.opens, 1);
      assert.equal(handles.size, 0);
    } finally { await shell.dispose(); }
  });

  for (const failWrite of ["ENOTSUP", "ENOSPC"] as const) test(`${route.name}: native ${failWrite} does not replay failed writes`, async () => {
    const { backing, shell, handles, state } = fixture([Uint8Array.of(1), Uint8Array.of(2)], { failWrite });
    await writeFuseFile(backing, "/out", original);
    try {
      const result = await shell.exec(route.command);
      assert.notEqual(result.exitCode, 0);
      assert.deepEqual(await readFuseFile(backing, "/out"), route.append ? original : new Uint8Array());
      assert.equal(state.writes + state.appends, 1);
      assert.equal(handles.size, 0);
    } finally { await shell.dispose(); }
  });

  test(`${route.name}: terminal budget stops incremental writes and drains handles`, async () => {
    const { backing, shell, handles, state } = fixture([Uint8Array.of(1, 2), Uint8Array.of(3, 4)], { maxOutputBytes: 3 });
    await writeFuseFile(backing, "/out", original);
    try {
      if (route.name === "curl -o") {
        const result = await shell.exec(route.command);
        assert.equal(result.exitCode, 0, result.stderr);
        assert.deepEqual(await readFuseFile(backing, "/out"), Uint8Array.of(1, 2, 3, 4));
      } else {
        await assert.rejects(shell.exec(route.command), error => error instanceof ShellLimitError && error.limit === "maxOutputBytes");
        const contents = await readFuseFile(backing, "/out");
        if (route.name === "tee" && contents.length === original.length) {
          // Upstream can exhaust the budget while tee is still opening /out.
          assert.equal(state.writes + state.appends, 0);
          assert.deepEqual(contents, original);
        } else {
          const bytes = contents.slice(route.append ? original.length : 0);
          assert.ok(bytes.length <= 2, "over-budget bytes must not reach the file");
          assert.deepEqual(bytes, Uint8Array.of(1, 2).slice(0, bytes.length));
        }
      }
      assert.equal(handles.size, 0);
    } finally { await shell.dispose(); }
  });

  test(`${route.name}: read-only admission preserves original`, async () => {
    const { backing, shell, handles, state } = fixture([Uint8Array.of(1)], { readOnly: true });
    await writeFuseFile(backing, "/out", original);
    try {
      assert.notEqual((await shell.exec(route.command)).exitCode, 0);
      assert.deepEqual(await readFuseFile(backing, "/out"), original);
      assert.equal(state.writes + state.appends, 0);
      assert.equal(handles.size, 0);
    } finally { await shell.dispose(); }
  });

  test(`${route.name}: cancellation drains retained writes and response`, async () => {
    const controller = new AbortController(), reason = new Error("cancel output");
    let sourceClosed = false;
    const { backing, shell, handles, state } = fixture([], { body: signal => (async function* () {
      try { yield Uint8Array.of(1); controller.abort(reason); signal.throwIfAborted(); }
      finally { sourceClosed = true; }
    })() });
    await writeFuseFile(backing, "/out", original);
    try {
      await assert.rejects(shell.exec(route.command, { signal: controller.signal }), error => error === reason);
      assert.equal(sourceClosed, true);
      assert.equal(handles.size, 0);
      assert.equal(state.disposed, 1);
      const result = await readFuseFile(backing, "/out");
      const untouched = !route.append && state.writes === 0 && Buffer.from(result).equals(original);
      if (state.opens === 0) assert.deepEqual(result, original);
      const bytes = untouched ? new Uint8Array() : result.slice(route.append ? original.length : 0);
      assert.ok(bytes.length <= 1);
      assert.deepEqual(bytes, Uint8Array.of(1).slice(0, bytes.length));
    } finally { await shell.dispose(); }
  });
}

for (const route of routes.filter(route => route.append)) for (const initial of [undefined, new Uint8Array(), original]) {
  for (const chunks of [[], [Uint8Array.of(195), Uint8Array.of(169)]] as const) test(`${route.name}: append-only native handle, initial ${initial?.length}, chunks ${chunks.length}`, async () => {
    const { backing, shell, handles, state } = fixture(chunks, { appendOnly: true });
    if (initial) await writeFuseFile(backing, "/out", initial);
    try {
      const result = await shell.exec(route.command);
      assert.equal(result.exitCode, 0, result.stderr);
      assert.deepEqual(await readFuseFile(backing, "/out"), new Uint8Array(Buffer.concat([initial ?? new Uint8Array(), ...chunks])));
      assert.equal(state.writes, 0);
      assert.equal(handles.size, 0);
    } finally { await shell.dispose(); }
  });
}

for (const route of routes.filter(route => route.append)) test(`${route.name}: unsupported native append preserves original`, async () => {
  const { backing, shell, handles } = fixture([Uint8Array.of(1)], { noAppend: true });
  await writeFuseFile(backing, "/out", original);
  try {
    assert.notEqual((await shell.exec(route.command)).exitCode, 0);
    assert.deepEqual(await readFuseFile(backing, "/out"), original);
    assert.equal(handles.size, 0);
  } finally { await shell.dispose(); }
});

test("nonzero command still truncates native redirection", async () => {
  const { backing, shell, handles } = fixture([]);
  await writeFuseFile(backing, "/out", original);
  try {
    assert.equal((await shell.exec("false >/out")).exitCode, 1);
    assert.deepEqual(await readFuseFile(backing, "/out"), new Uint8Array());
    assert.equal(handles.size, 0);
  } finally { await shell.dispose(); }
});

test("duplicated descriptors share one native handle and cursor", async () => {
  const { backing, shell, handles, state } = fixture([]);
  try {
    const result = await shell.exec("{ printf a >&3; printf b >&4; printf c >&3; } 3>/out 4>&3");
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(new TextDecoder().decode(await readFuseFile(backing, "/out")), "abc");
    assert.equal(state.opens, 1);
    assert.equal(handles.size, 0);
  } finally { await shell.dispose(); }
});

test("concurrent native opens retain independent output handles", async () => {
  const { backing, shell, handles, state } = fixture([]);
  await writeFuseFile(backing, "/out", original);
  try {
    const result = await shell.exec("printf data >/out 2>/out");
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(new TextDecoder().decode(await readFuseFile(backing, "/out")), "data");
    assert.equal(state.opens, 2);
    assert.equal(handles.size, 0);
  } finally { await shell.dispose(); }
});

test("ignored retained writer failures prevent successful shell completion", async () => {
  const { backing, shell, handles } = fixture([], { failWrite: "ENOSPC" });
  await writeFuseFile(backing, "/out", original);
  shell.commands.register({ name: "ignore-write", async execute(context) {
    await context.stdout.write(Uint8Array.of(1)).catch(() => {});
    return { exitCode: 0 };
  } });
  try {
    assert.notEqual((await shell.exec("ignore-write >/out")).exitCode, 0);
    assert.deepEqual(await readFuseFile(backing, "/out"), new Uint8Array());
    assert.equal(handles.size, 0);
  } finally { await shell.dispose(); }
});

test("early downstream closure stops producer and joins native writers", async () => {
  const { shell, handles, state } = fixture(Array.from({ length: 8 }, () => new Uint8Array(65536)));
  try {
    const result = await shell.exec("curl https://example.invalid/body | tee /out /second | head -c 1");
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stdoutBytes.length, 1);
    assert.equal(handles.size, 0);
    assert.equal(state.disposed, 1);
    assert.ok(state.produced < 8);
  } finally { await shell.dispose(); }
});

test("writable native mount operates beneath a read-only root", async () => {
  const backing = createMemoryFuseFileSystem();
  const fs = createMountFuseFileSystem([
    { path: "/", core: createReadOnlyFuseFileSystem(createMemoryFuseFileSystem()), readOnly: true },
    { path: "/writable", core: backing, readOnly: false },
  ]);
  const shell = new Shell({ fs }).use(agentCommands());
  try {
    for (const command of ["printf a >/writable/out", "printf b >>/writable/out", "printf c | tee /writable/tee"]) {
      const result = await shell.exec(command);
      assert.equal(result.exitCode, 0, result.stderr);
    }
    assert.equal(new TextDecoder().decode(await readFuseFile(backing, "/out")), "ab");
    assert.equal(new TextDecoder().decode(await readFuseFile(backing, "/tee")), "c");
  } finally { await shell.dispose(); }
});

test("curl headers use native output without consuming the terminal budget", async () => {
  const { backing, shell, handles, state } = fixture([], { maxOutputBytes: 8 });
  try {
    const result = await shell.exec("curl -D /headers https://example.invalid/body");
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stdout, "");
    assert.equal(new TextDecoder().decode(await readFuseFile(backing, "/headers")), "HTTP/1.1 200 OK\r\n\r\n");
    assert.equal(state.opens, 1);
    assert.equal(handles.size, 0);
  } finally { await shell.dispose(); }
});

for (const command of ["printf x >/out", "printf x | tee /out", "curl -o /out https://example.invalid/body", "curl -D /out https://example.invalid/body", "printf x | sed 'w /out'"]) {
  for (const existing of [false, true]) test(`append-only core refuses overwrite before mutation: ${command}, existing ${existing}`, async () => {
    const { backing, shell, handles, state } = fixture([Uint8Array.of(1)], { appendOnly: true });
    if (existing) await writeFuseFile(backing, "/out", original);
    try {
      assert.notEqual((await shell.exec(command)).exitCode, 0);
      if (existing) assert.deepEqual(await readFuseFile(backing, "/out"), original);
      else await assert.rejects(statFusePath(backing, "/out"), { code: "ENOENT" });
      assert.equal(state.opens, 0);
      assert.equal(state.writes + state.appends, 0);
      assert.equal(handles.size, 0);
    } finally { await shell.dispose(); }
  });
}

for (const route of routes) test(`${route.name}: wall-clock cancellation closes a blocked response and all output handles`, async () => {
  const watchdog = setTimeout(() => { assert.fail("wall-clock cancellation did not settle"); }, 500);
  let closed = false;
  const { shell, handles, state } = fixture([], { maxWallClockMs: 30, body: (signal): AsyncIterableIterator<Uint8Array> => ({
    [Symbol.asyncIterator]() { return this; },
    next() { return new Promise<IteratorResult<Uint8Array>>((_, reject) => {
      if (signal.aborted) reject(signal.reason);
      else signal.addEventListener("abort", () => reject(signal.reason), { once: true });
    }); },
    async return() { closed = true; return { done: true, value: undefined }; },
  }) });
  try {
    await assert.rejects(shell.exec(route.command), error => error instanceof ShellLimitError && error.limit === "maxWallClockMs");
    assert.equal(closed, true);
    assert.equal(state.disposed, 1);
    assert.equal(handles.size, 0);
  } finally { clearTimeout(watchdog); await shell.dispose(); }
});

for (const route of routes.filter(route => !route.name.startsWith("tee"))) test(`${route.name}: failed writer closes the network producer without requesting more bytes`, async () => {
  let closed = false, produced = 0;
  const { shell, handles, state } = fixture([], { failWrite: "ENOSPC", body: (): AsyncIterableIterator<Uint8Array> => ({
    [Symbol.asyncIterator]() { return this; },
    async next() { produced++; return { done: false, value: Uint8Array.of(1) }; },
    async return() { closed = true; return { done: true, value: undefined }; },
  }) });
  try {
    assert.notEqual((await shell.exec(route.command)).exitCode, 0);
    assert.equal(closed, true);
    assert.equal(state.disposed, 1);
    assert.equal(handles.size, 0);
    assert.ok(produced <= 2, "backpressure bounds producer reads after failure");
  } finally { await shell.dispose(); }
});

test("a swallowed curl source failure still fails native shell redirection", async () => {
  const failure = new Error("broken network response");
  const { backing, shell, state, handles } = fixture([], { body: () => (async function* () {
    yield Uint8Array.of(1);
    throw failure;
  })() });
  await writeFuseFile(backing, "/out", original);
  try {
    const result = await shell.exec("{ curl https://example.invalid/body; true; } >/out");
    assert.notEqual(result.exitCode, 0);
    assert.deepEqual(await readFuseFile(backing, "/out"), Uint8Array.of(1));
    assert.equal(handles.size, 0);
    assert.equal(state.disposed, 1);
  } finally { await shell.dispose(); }
});

test("tee preserves successful destinations when one native writer fails", async () => {
  const { backing, shell, fs, handles } = fixture([Uint8Array.of(1), Uint8Array.of(2)]);
  const bad = await fs.create!(fs.root, new TextEncoder().encode("bad"), { flag: "w" });
  await fs.release(bad.ino, bad.fh);
  const write = fs.write!;
  fs.write = async (ino, ...args) => {
    if (ino === bad.ino) throw new FsError("ENOSPC");
    return write(ino, ...args);
  };
  try {
    const result = await shell.exec("curl https://example.invalid/body | tee /out /bad /last");
    assert.equal(result.exitCode, 1);
    assert.deepEqual(result.stdoutBytes, Uint8Array.of(1, 2));
    assert.deepEqual(await readFuseFile(backing, "/out"), Uint8Array.of(1, 2));
    assert.deepEqual(await readFuseFile(backing, "/last"), Uint8Array.of(1, 2));
    assert.deepEqual(await readFuseFile(backing, "/bad"), new Uint8Array());
    assert.equal(handles.size, 0);
  } finally { await fs.forget(bad.ino, 1); await shell.dispose(); }
});

test("tee keeps its first committed chunk when the next chunk exceeds the output budget", async () => {
  let wrote!: () => void;
  const firstWrite = new Promise<void>(resolve => { wrote = resolve; });
  const { backing, fs, shell, handles, state } = fixture([], {
    maxOutputBytes: 6,
    body: async function* (signal) {
      yield Uint8Array.of(1, 2);
      signal.addEventListener("abort", wrote, { once: true });
      try {
        signal.throwIfAborted();
        await firstWrite;
        signal.throwIfAborted();
        yield Uint8Array.of(3, 4);
      } finally { signal.removeEventListener("abort", wrote); }
    },
  });
  const write = fs.write!;
  fs.write = async (...args) => {
    const count = await write(...args);
    wrote();
    return count;
  };
  try {
    await writeFuseFile(backing, "/out", original);
    await assert.rejects(shell.exec("curl https://example.invalid/body | tee /out"), error => error instanceof ShellLimitError && error.limit === "maxOutputBytes");
    assert.equal(state.writes, 1);
    assert.deepEqual(await readFuseFile(backing, "/out"), Uint8Array.of(1, 2));
    assert.equal(handles.size, 0);
  } finally { await shell.dispose(); }
});
