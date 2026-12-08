import assert from "node:assert/strict";
import test from "node:test";
import { createMountFileSystem, createReadOnlyFileSystem, FsError, MemoryFileSystem, type FileSystem, type ReadFileOptions } from "poe-code/safe-fs";
import { standardCommands } from "../../src/commands/index.js";
import { bufferLimit, input } from "../../src/commands/internal.js";
import { collectBytes, toByteSource, type CommandContext } from "../../src/contracts/index.js";
import { Shell, ShellLimitError } from "../../src/shell/index.js";
import { fileInput } from "../../src/shell/input.js";

for (const command of ["cat /big", "head /big", "tail /big", "grep x /big", "sort /big", "uniq /big", "cut -c1 /big", "cp /big /copy", "cmp /big /other", "shuf /big", "printf '%0100d' 1 | numfmt"]) {
  test(`${command} enforces the shell file input budget`, async () => {
    const fs = new MemoryFileSystem();
    await fs.writeFile("/big", new TextEncoder().encode("x".repeat(1024)));
    await fs.writeFile("/other", new TextEncoder().encode("x".repeat(1024)));
    const shell = new Shell({ fs: fs.fuse!, limits: { maxInputBytes: 32 } }).use(standardCommands());
    try { await assert.rejects(shell.exec(command), error => error instanceof ShellLimitError && error.limit === "maxInputBytes"); }
    finally { await shell.dispose(); }
  });
}

test("cp counts successive retained reads and accepts the exact byte limit", async () => {
  const fs = new MemoryFileSystem();
  const bytes = new Uint8Array(65_537).fill(120);
  await fs.writeFile("/big", bytes);
  const shell = new Shell({ fs: fs.fuse!, limits: { maxInputBytes: bytes.length } }).use(standardCommands());
  try {
    assert.equal((await shell.exec("cp /big /exact")).exitCode, 0);
    assert.deepEqual(await fs.readFile("/exact"), bytes);
    await assert.rejects(shell.exec("cp /big /overflow", { limits: { maxInputBytes: bytes.length - 1 } }),
      error => error instanceof ShellLimitError && error.limit === "maxInputBytes");
  } finally { await shell.dispose(); }
});

for (const boxed of [false, true]) {
  for (const streaming of [false, undefined]) {
    test(`mounted buffered redirections: boxed=${boxed}, streaming=${streaming}`, async () => {
      const backend = await retainedBackend();
      backend.readStream = (path) => ({ [Symbol.asyncIterator]: () => ({
        async next(): Promise<IteratorResult<Uint8Array>> { throw new FsError("ENOTSUP", { syscall: "readStream", path }); },
      }) });
      const capabilities = { ...backend.capabilities };
      if (streaming === undefined) delete capabilities.streamingRead;
      else capabilities.streamingRead = streaming;
      const mounted = { ...backend, capabilities };
      const fs = createMountFileSystem({ root: createReadOnlyFileSystem(new MemoryFileSystem()), mounts: {
        "/data": boxed ? createReadOnlyFileSystem(mounted) : mounted,
        "/scratch": new MemoryFileSystem(),
      } });
      assert.equal(fs.capabilities.streamingRead, undefined);
      const shell = new Shell({ fs: fs.fuse! }).use(standardCommands());
      try {
        for (const [script, expected] of [
          ["cat /data/note", "buffered\n"],
          ["cat < /data/note", "buffered\n"],
          ["read -r value < /data/note; printf '%s' \"$value\"", "buffered"],
          ["printf '%s' \"$(< /data/note)\"", "buffered"],
        ]) {
          const result = await shell.exec(script!);
          assert.equal(result.stderr, "", script);
          assert.equal(result.exitCode, 0, script);
          assert.equal(result.stdout, expected, script);
        }
      } finally { await shell.dispose(); }
    });
  }
}

for (const partial of [false, true]) {
  for (const code of ["ENOTSUP", "EIO", "EACCES", "ENOENT"] as const) {
    test(`redirected ${code} ${partial ? "after" : "before"} bytes preserves errors and cleanup`, async (suite) => {
      const backend = await bufferedBackend();
      const failure = new FsError(code);
      const closed = suite.mock.fn();
      const fs = { ...backend, capabilities: {}, readStream: async function* () {
        try {
          if (partial) yield Uint8Array.of(65);
          throw failure;
        } finally { closed(); }
      } };
      const read = suite.mock.method(fs, "readFile");
      const source = await fileInput(fs, "/note", 9, new AbortController().signal);
      const collected = collectBytes(source, { maxBytes: 100 });
      const fallback = !partial && code === "ENOTSUP";
      if (fallback) assert.equal(new TextDecoder().decode(await collected), "buffered\n");
      else await assert.rejects(collected, error => error === failure);
      assert.equal(read.mock.callCount(), fallback ? 1 : 0);
      assert.equal(closed.mock.callCount(), 1);
    });
  }
}

test("mounted redirected fallback forwards input limits and rejects dishonest buffers", async (suite) => {
  const backend = await bufferedBackend();
  const read = suite.mock.method(backend, "readFile", async (_path: string, options?: ReadFileOptions) => {
    assert.equal(options?.maxBytes, 8);
    assert.ok(options?.signal);
    return new Uint8Array(9);
  });
  const fs = createMountFileSystem({ root: new MemoryFileSystem(), mounts: { "/data": backend } });
  const shell = new Shell({ fs: fs.fuse!, limits: { maxInputBytes: 8, maxOutputBytes: 1000 } }).use(standardCommands());
  try {
    const result = await shell.exec("cat < /data/note");
    assert.equal(result.exitCode, 1);
    assert.match(result.stderr, /EFBIG|file too large/i);
    assert.equal(read.mock.callCount(), 1);
  } finally { await shell.dispose(); }
});

test("redirected cancellation never falls back even for ENOTSUP", async (suite) => {
  for (const preAborted of [false, true]) {
    const backend = await bufferedBackend();
    const controller = new AbortController();
    const failure = new FsError("ENOTSUP");
    const closed = suite.mock.fn();
    const fs = { ...backend, capabilities: {}, readStream: () => ({ [Symbol.asyncIterator]: () => ({
      async next(): Promise<IteratorResult<Uint8Array>> { controller.abort(failure); throw failure; },
      async return(): Promise<IteratorResult<Uint8Array>> { closed(); return { done: true, value: undefined }; },
    }) }) };
    const read = suite.mock.method(fs, "readFile");
    if (preAborted) controller.abort(failure);
    await assert.rejects(async () => {
      const source = await fileInput(fs, "/note", 100, controller.signal);
      await collectBytes(source, { maxBytes: 100 });
    }, error => error === failure);
    assert.equal(read.mock.callCount(), 0);
    assert.equal(closed.mock.callCount(), preAborted ? 0 : 1);
  }
});

test("redirected buffered sources read only on demand and close unused inputs without reading", async suite => {
  const backend = await bufferedBackend();
  const read = suite.mock.method(backend, "readFile");
  const fs = createMountFileSystem({ root: new MemoryFileSystem(), mounts: { "/data": backend } });
  const source = await fileInput(fs, "/data/note", 9, new AbortController().signal);
  assert.equal(read.mock.callCount(), 0);
  const unused = source[Symbol.asyncIterator]();
  await unused.return?.();
  assert.equal(read.mock.callCount(), 0);
  const consumed = await fileInput(fs, "/data/note", 9, new AbortController().signal);
  assert.equal(read.mock.callCount(), 0);
  assert.equal(new TextDecoder().decode(await collectBytes(consumed, { maxBytes: 9 })), "buffered\n");
  assert.equal(read.mock.callCount(), 1);
});

test("redirected fallback cancels pending reads and observes late failures", async (suite) => {
  const backend = await bufferedBackend();
  const controller = new AbortController();
  const failure = new Error("cancel redirected fallback");
  let start!: () => void;
  const started = new Promise<void>(resolve => { start = resolve; });
  let rejectRead!: (reason: unknown) => void;
  suite.mock.method(backend, "readFile", async (_path: string, options?: ReadFileOptions) => {
    assert.equal(options?.signal, controller.signal);
    assert.equal(options?.maxBytes, 9);
    start();
    return new Promise<Uint8Array>((_resolve, reject) => { rejectRead = reject; });
  });
  const fs = createMountFileSystem({ root: new MemoryFileSystem(), mounts: { "/data": backend } });
  const source = await fileInput(fs, "/data/note", 9, controller.signal);
  const reading = collectBytes(source, { maxBytes: 100 });
  const rejected = assert.rejects(reading, error => error === failure);
  assert.equal(await Promise.race([started.then(() => "started"), reading.then(() => "finished", () => "failed")]), "started");
  controller.abort(failure);
  await rejected;
  rejectRead(new Error("late read failure"));
});

test("redirected live streams close on early consumption without buffered reads", async (suite) => {
  const backend = await bufferedBackend();
  const read = suite.mock.method(backend, "readFile");
  const closed = suite.mock.fn();
  let pulls = 0;
  const fs = { ...backend, capabilities: {}, readStream: async function* () {
    try {
      pulls++;
      yield Uint8Array.of(65);
      pulls++;
      yield Uint8Array.of(66);
    } finally { closed(); }
  } };
  const shell = new Shell({ fs }).use(standardCommands());
  try {
    const result = await shell.exec("head -c 1 < /note");
    assert.equal(result.stdout, "A");
    assert.equal(result.stderr, "");
    assert.equal(result.exitCode, 0);
    assert.equal(pulls, 1);
    assert.equal(closed.mock.callCount(), 1);
    assert.equal(read.mock.callCount(), 0);
  } finally { await shell.dispose(); }
});

test("redirected fallback waits for stream cleanup and handles synchronous unsupported reads", async (suite) => {
  for (const synchronous of [false, true]) {
    const backend = await bufferedBackend();
    const failure = new FsError("ENOTSUP");
    let closed = synchronous;
    const fs = { ...backend, capabilities: {}, readStream() {
      if (synchronous) throw failure;
      return { [Symbol.asyncIterator]() { return {
        async next(): Promise<IteratorResult<Uint8Array>> { throw failure; },
        async return(): Promise<IteratorResult<Uint8Array>> {
          await Promise.resolve();
          closed = true;
          return { done: true, value: undefined };
        },
      }; } };
    } };
    const read = suite.mock.method(fs, "readFile", async () => {
      assert.equal(closed, true);
      return Uint8Array.of(65);
    });
    const source = await fileInput(fs, "/note", 1, new AbortController().signal);
    assert.deepEqual(await collectBytes(source, { maxBytes: 1 }), Uint8Array.of(65));
    assert.equal(read.mock.callCount(), 1);
  }
});

test("redirected early-close errors cannot trigger fallback after an empty chunk", async (suite) => {
  const backend = await bufferedBackend();
  const failure = new FsError("ENOTSUP");
  const fs = { ...backend, capabilities: {}, readStream: () => ({ [Symbol.asyncIterator]: () => ({
    async next(): Promise<IteratorResult<Uint8Array>> { return { done: false, value: new Uint8Array() }; },
    async return(): Promise<IteratorResult<Uint8Array>> { throw failure; },
  }) }) };
  const read = suite.mock.method(fs, "readFile");
  const source = await fileInput(fs, "/note", 9, new AbortController().signal);
  const iterator = source[Symbol.asyncIterator]();
  assert.equal((await iterator.next()).done, false);
  await assert.rejects(async () => iterator.return!(), error => error === failure);
  assert.equal(read.mock.callCount(), 0);
});

test("redirected pending streams close once on cancellation without fallback", async (suite) => {
  const backend = await bufferedBackend();
  const controller = new AbortController();
  const failure = new FsError("ENOTSUP");
  let start!: () => void;
  const started = new Promise<void>(resolve => { start = resolve; });
  let rejectRead!: (reason: unknown) => void;
  const close = suite.mock.fn(async () => ({ done: true as const, value: undefined }));
  const fs = { ...backend, capabilities: {}, readStream() {
    return { [Symbol.asyncIterator]() { return {
      next() {
        start();
        return new Promise<IteratorResult<Uint8Array>>((_resolve, reject) => { rejectRead = reject; });
      },
      return: close,
    }; } };
  } };
  const read = suite.mock.method(fs, "readFile");
  const source = await fileInput(fs, "/note", 9, controller.signal);
  const reading = collectBytes(source, { maxBytes: 100 });
  const rejected = assert.rejects(reading, error => error === failure);
  await started;
  controller.abort(failure);
  await rejected;
  assert.equal(close.mock.callCount(), 1);
  assert.equal(read.mock.callCount(), 0);
  rejectRead(new Error("late stream failure"));
});

for (const streaming of [false, true]) {
  for (const size of [65_537, 65_538]) {
    test(`redirected input has an independent bound: streaming=${streaming}, size=${size}`, async () => {
      const fs: FileSystem = new MemoryFileSystem();
      Object.defineProperty(fs, "capabilities", { value: { ...fs.capabilities, open: false } });
      if (!streaming) Object.defineProperty(fs, "readStream", { value: undefined });
      await fs.writeFile("/large", new Uint8Array(size));
      const shell = new Shell({ fs: fs.fuse!, limits: { maxInputBytes: 65_537, maxOutputBytes: 65_536 } }).use(standardCommands());
      try {
        const result = await shell.exec("wc -c < /large");
        if (size === 65_537) {
          assert.equal(result.exitCode, 0, result.stderr);
          assert.equal(result.stdout.trim(), "65537");
          await assert.rejects(shell.exec("cat < /large"), error => error instanceof ShellLimitError && error.limit === "maxOutputBytes");
        } else {
          assert.notEqual(result.exitCode, 0);
          assert.match(result.stderr, /EFBIG|file too large/i);
        }
      } finally { await shell.dispose(); }
    });
  }

  test(`redirected input preserves cancellation: streaming=${streaming}`, async () => {
    const fs: FileSystem = new MemoryFileSystem();
    Object.defineProperty(fs, "capabilities", { value: { ...fs.capabilities, open: false } });
    await fs.writeFile("/input", new Uint8Array([1]));
    const controller = new AbortController();
    const reason = new Error("cancel redirected read");
    let closed = false;
    if (streaming) {
      fs.readStream = () => (async function* () {
        try { controller.abort(reason); yield new Uint8Array([1]); }
        finally { closed = true; }
      })();
    } else {
      Object.defineProperty(fs, "readStream", { value: undefined });
      fs.readFile = async (_path, options) => {
        assert.equal(options?.maxBytes, 100);
        assert.ok(options?.signal);
        controller.abort(reason);
        return new Uint8Array([1]);
      };
    }
    const shell = new Shell({ fs: fs.fuse!, limits: { maxInputBytes: 100 } }).use(standardCommands());
    try {
      await assert.rejects(shell.exec("wc -c < /input", { signal: controller.signal }), error => error === reason);
      if (streaming) assert.equal(closed, true);
    } finally { await shell.dispose(); }
  });
}

test("redirected input rejects oversized adapter results and counts stream chunks cumulatively", async () => {
  for (const streaming of [false, true]) {
    const fs: FileSystem = new MemoryFileSystem();
    Object.defineProperty(fs, "capabilities", { value: { ...fs.capabilities, open: false } });
    await fs.writeFile("/input", new Uint8Array([1]));
    let closed = false;
    if (streaming) {
      fs.readStream = () => (async function* () {
        try { yield new Uint8Array(3); yield new Uint8Array(3); }
        finally { closed = true; }
      })();
    } else {
      Object.defineProperty(fs, "readStream", { value: undefined });
      fs.readFile = async () => new Uint8Array(6);
    }
    const shell = new Shell({ fs: fs.fuse!, limits: { maxInputBytes: 5 } }).use(standardCommands());
    try {
      const result = await shell.exec("wc -c < /input");
      assert.notEqual(result.exitCode, 0);
      assert.match(result.stderr, /EFBIG|file too large/i);
      if (streaming) assert.equal(closed, true);
    } finally { await shell.dispose(); }
  }
});

test("redirected input honors disabled streaming and execution-specific input limits", async () => {
  const fs = await bufferedBackend();
  fs.readStream = () => { throw new Error("disabled readStream"); };
  const shell = new Shell({ fs, limits: { maxInputBytes: 1 } }).use(standardCommands());
  try {
    const result = await shell.exec("wc -c < /note", { limits: { maxInputBytes: 9 } });
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stdout.trim(), "9");
    assert.equal((await shell.exec("wc -c < /note")).exitCode, 1);
  } finally { await shell.dispose(); }
});

async function bufferedBackend(readOnly = false, retainedRead = false): Promise<FileSystem> {
  const memory = new MemoryFileSystem();
  await memory.writeFile("/note", new TextEncoder().encode("buffered\n"));
  const backend = readOnly ? createReadOnlyFileSystem(memory) : memory;
  return {
    capabilities: { readOnly, ...(retainedRead ? { retainedRead: true } : {}), streamingRead: false },
    ...(retainedRead ? { openReadFile: backend.openReadFile!.bind(backend) } : {}),
    readFile: backend.readFile.bind(backend),
    writeFile: backend.writeFile.bind(backend),
    appendFile: backend.appendFile.bind(backend),
    stat: backend.stat.bind(backend),
    lstat: backend.lstat.bind(backend),
    readdir: backend.readdir.bind(backend),
    mkdir: backend.mkdir.bind(backend),
    rm: backend.rm.bind(backend),
    rename: backend.rename.bind(backend),
    copyFile: backend.copyFile.bind(backend),
    realpath: backend.realpath.bind(backend),
    access: backend.access.bind(backend),
  };
}

async function retainedBackend(readOnly = false) {
  const backend = await bufferedBackend(readOnly, true);
  assert.ok(backend.openReadFile);
  return { ...backend, openReadFile: backend.openReadFile };
}

function context(fs: FileSystem, signal = new AbortController().signal): CommandContext {
  return {
    command: "cat", args: [], cwd: "/", env: {}, fs, signal,
    stdin: toByteSource(""),
    stdout: { async write() { assert.fail("input must not write stdout"); } },
    stderr: { async write() { assert.fail("input must not write stderr"); } },
  };
}

test("Shell cat reads required-method-only catalog and persisted-memory mounts", async (suite) => {
  const inputs = await retainedBackend(true);
  const memory = await retainedBackend();
  const inputRead = suite.mock.method(inputs, "openReadFile");
  const memoryRead = suite.mock.method(memory, "openReadFile");
  const fs = createMountFileSystem({ root: new MemoryFileSystem(), mounts: { "/inputs": inputs, "/memory": memory } });
  assert.equal(inputs.readStream, undefined);
  assert.equal(memory.readStream, undefined);
  assert.equal(fs.capabilities.streamingRead, undefined);
  const shell = new Shell({ fs: fs.fuse! }).use(standardCommands());
  try {
    const result = await shell.exec("cat /inputs/note; printf 'persisted\\n' > /memory/note; cat /memory/note");
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stderr, "");
    assert.equal(result.stdout, "buffered\npersisted\n");
    for (const read of [inputRead, memoryRead]) {
      assert.equal(read.mock.callCount(), 1);
      assert.ok(read.mock.calls[0]!.arguments[1]?.signal instanceof AbortSignal);
    }
    const denied = await shell.exec("printf changed > /inputs/note");
    assert.equal(denied.exitCode, 1);
    assert.ok(denied.stderr.includes("/inputs/note: Read-only file system"));
    assert.equal(new TextDecoder().decode(await inputs.readFile("/note")), "buffered\n");
  } finally { await shell.dispose(); }
});

test("input honors streamingRead false even when a method exists", async (suite) => {
  const fs = await retainedBackend();
  const stream = suite.mock.fn(() => { throw new Error("disabled stream called"); });
  fs.readStream = stream;
  const bytes = await collectBytes(input(context(fs), "/note"), { maxBytes: bufferLimit });
  assert.equal(new TextDecoder().decode(bytes), "buffered\n");
  assert.equal(stream.mock.callCount(), 0);
});

test("a mixed mount preserves genuine streaming and closes on early consumption", async (suite) => {
  const backend = await retainedBackend();
  let pulls = 0;
  let closed = false;
  backend.readStream = async function* () {
    try {
      pulls++;
      yield Uint8Array.of(65);
      pulls++;
      yield Uint8Array.of(66);
    } finally { closed = true; }
  };
  const read = suite.mock.method(backend, "openReadFile");
  const fs = createMountFileSystem({
    root: new MemoryFileSystem(),
    mounts: { "/stream": { ...backend, capabilities: { retainedRead: true, streamingRead: true } }, "/buffer": await retainedBackend() },
  });
  const shell = new Shell({ fs: fs.fuse! }).use(standardCommands());
  try {
    const result = await shell.exec("head -c 1 /stream/note");
    assert.equal(result.stdout, "A");
    assert.equal(result.stderr, "");
    assert.equal(result.exitCode, 0);
    assert.equal(pulls, 1);
    assert.equal(closed, true);
    assert.equal(read.mock.callCount(), 0);
  } finally { await shell.dispose(); }
});

for (const partial of [false, true]) {
  for (const code of ["ENOTSUP", "EIO", "EACCES"] as const) {
    test(`input ${code} ${partial ? "after bytes" : "before bytes"} only retries unsupported pre-data reads`, async (suite) => {
      const backend = await retainedBackend();
      backend.readStream = async function* () {
        if (partial) yield Uint8Array.of(65);
        throw new FsError(code, { syscall: "readStream", path: "/note" });
      };
      const read = suite.mock.method(backend, "openReadFile");
      const fs = createMountFileSystem({ root: new MemoryFileSystem(), mounts: {
        "/data": { ...backend, capabilities: { retainedRead: true, streamingRead: true } },
      } });
      const shell = new Shell({ fs: fs.fuse! }).use(standardCommands());
      try {
        const result = await shell.exec("cat /data/note");
        const fallback = code === "ENOTSUP" && !partial;
        assert.equal(result.exitCode, fallback ? 0 : 1, result.stderr);
        assert.equal(result.stdout, fallback ? "buffered\n" : partial ? "A" : "");
        assert.equal(result.stderr, fallback ? "" : `cat: ${new FsError(code, { syscall: "readStream", path: "/data/note" }).message}\n`);
        assert.equal(read.mock.callCount(), fallback ? 1 : 0);
      } finally { await shell.dispose(); }
    });
  }
}

test("input does not mistake a code-shaped noncanonical error for unsupported streaming", async (suite) => {
  const backend = await retainedBackend();
  const failure = Object.assign(new Error("unrelated"), { code: "ENOTSUP" });
  const fs = { ...backend, capabilities: { retainedRead: true }, readStream() { throw failure; } };
  const read = suite.mock.method(fs, "openReadFile");
  await assert.rejects(collectBytes(input(context(fs), "/note"), { maxBytes: bufferLimit }), error => error === failure);
  assert.equal(read.mock.callCount(), 0);
});

for (const mounted of [false, true]) {
  for (const control of ["return", "throw"] as const) {
    test(`input never retries ${mounted ? "mounted" : "direct"} empty-chunk ${control} failures`, async (suite) => {
      const backend = await retainedBackend();
      const failure = new FsError("ENOTSUP", { syscall: "readStream", path: "/note" });
      let closed = false;
      const streaming = { ...backend, capabilities: { retainedRead: true }, async *readStream() {
        try { yield new Uint8Array(); }
        finally {
          closed = true;
          if (control === "return") await Promise.reject(failure);
        }
      } };
      const read = suite.mock.method(streaming, "openReadFile");
      const fs = mounted ? createMountFileSystem({ root: new MemoryFileSystem(), mounts: { "/data": streaming } }) : streaming;
      const source = input(context(fs), mounted ? "/data/note" : "/note")[Symbol.asyncIterator]();
      assert.deepEqual(await source.next(), { done: false, value: new Uint8Array() });
      await assert.rejects(control === "return" ? source.return!() : source.throw!(failure), error =>
        control === "throw" || !mounted ? error === failure : error instanceof FsError && error.code === "ENOTSUP");
      assert.equal(closed, true);
      assert.equal(read.mock.callCount(), 0);
    });
  }
}

test("input can still fall back on a producer ENOTSUP after an empty chunk", async (suite) => {
  const backend = await retainedBackend();
  const fs = { ...backend, capabilities: { retainedRead: true }, async *readStream() {
    yield new Uint8Array();
    throw new FsError("ENOTSUP");
  } };
  const read = suite.mock.method(fs, "openReadFile");
  const bytes = await collectBytes(input(context(fs), "/note"), { maxBytes: bufferLimit });
  assert.equal(new TextDecoder().decode(bytes), "buffered\n");
  assert.equal(read.mock.callCount(), 1);
});

test("buffered fallback preserves canonical read errors and the mounted path", async (suite) => {
  const backend = await retainedBackend();
  const read = suite.mock.method(backend, "openReadFile", async (_path: string) => {
    throw new FsError("EFBIG", { syscall: "openReadFile", path: "/note" });
  });
  const fs = createMountFileSystem({ root: new MemoryFileSystem(), mounts: { "/data": backend } });
  await assert.rejects(collectBytes(input(context(fs), "/data/note"), { maxBytes: bufferLimit }), error =>
    error instanceof FsError && error.code === "EFBIG" && error.path === "/data/note" && error.syscall === "openReadFile");
  assert.equal(read.mock.callCount(), 1);
});

test("buffered input leaves finite admission to its caller", async (suite) => {
  const fs = await retainedBackend();
  const bytes = Uint8Array.of(1, 2, 3, 4, 5, 6, 7, 8, 9);
  suite.mock.method(fs, "readFile", async () => bytes);
  suite.mock.method(fs, "openReadFile", async () => ({
    async stat() { return fs.stat("/note"); },
    async read(position: number, maximum: number) { return bytes.subarray(position, position + maximum); },
    async close() {},
  }));
  assert.deepEqual(await collectBytes(input(context(fs), "/note"), {}), bytes);
  await assert.rejects(fileInput(fs, "/note", 8, new AbortController().signal), { code: "EFBIG" });
});

test("Shell output limits still apply to buffered mounted input", async (suite) => {
  const backend = await retainedBackend();
  const read = suite.mock.method(backend, "openReadFile");
  const fs = createMountFileSystem({ root: new MemoryFileSystem(), mounts: { "/data": backend } });
  const shell = new Shell({ fs: fs.fuse!, limits: { maxOutputBytes: 3 } }).use(standardCommands());
  try {
    await assert.rejects(shell.exec("cat /data/note"), ShellLimitError);
    assert.equal(read.mock.callCount(), 1);
  } finally { await shell.dispose(); }
});

test("pre-aborted input never starts a read", async (suite) => {
  const fs = await retainedBackend();
  const read = suite.mock.method(fs, "openReadFile");
  const failure = new FsError("ENOTSUP");
  await assert.rejects(collectBytes(input(context(fs, AbortSignal.abort(failure)), "/note"), { maxBytes: bufferLimit }), error => error === failure);
  assert.equal(read.mock.callCount(), 0);
});

for (const reason of [false, 0, "", null]) {
  for (const kind of ["stdin", "buffered", "streaming"] as const) {
    test(`${kind} input defers ${String(reason)} cancellation until iteration without touching its source`, async () => {
      const backend = await retainedBackend();
      let accesses = 0;
      const unexpected = (): never => { accesses++; throw new Error("cancelled input was accessed"); };
      const fs: FileSystem = {
        ...backend,
        capabilities: { ...backend.capabilities, streamingRead: kind === "streaming" },
        ...(kind === "streaming" ? {} : { capabilitiesFor: unexpected }),
        openReadFile: unexpected,
        readFile: unexpected,
        readStream: unexpected,
      };
      for (const preAborted of [true, false]) {
        const controller = new AbortController();
        if (preAborted) controller.abort(reason);
        const source = input({ ...context(fs, controller.signal), stdin: { [Symbol.asyncIterator]: unexpected } }, kind === "stdin" ? "-" : "/note");
        assert.equal(accesses, 0);
        if (!preAborted) controller.abort(reason);
        await assert.rejects(source[Symbol.asyncIterator]().next(), error => error === reason);
        assert.equal(accesses, 0);
      }
    });
  }
}

test("synchronous file input acquires one stream lazily and keeps synchronous reads", async () => {
  const backend = await retainedBackend();
  let streams = 0;
  let pulls = 0;
  const fs = { ...backend, capabilities: { retainedRead: true }, readStream() {
    streams++;
    return { [Symbol.asyncIterator]: () => ({
      tryNextSync() { return ++pulls === 1 ? { done: false, value: Uint8Array.of(65) } : { done: true, value: undefined }; },
      next: async () => assert.fail("synchronous input started an asynchronous read"),
    }) };
  } };
  const source = input(context(fs), "/note");
  assert.equal(streams, 0);
  const iterator = source[Symbol.asyncIterator]() as AsyncIterator<Uint8Array> & { tryNextSync(): IteratorResult<Uint8Array> | undefined };
  assert.deepEqual(iterator.tryNextSync(), { done: false, value: Uint8Array.of(65) });
  assert.deepEqual(iterator.tryNextSync(), { done: true, value: undefined });
  assert.equal(streams, 1);
});

for (const synchronous of [false, true]) test(`file input closes an iterator acquired during cancellation with synchronous=${synchronous}`, async () => {
  const backend = await retainedBackend();
  const controller = new AbortController();
  let reads = 0;
  let closes = 0;
  const fs = { ...backend, capabilities: { retainedRead: true }, readStream() {
    return { [Symbol.asyncIterator]() {
      controller.abort(false);
      return {
        ...(synchronous ? { tryNextSync() { reads++; return { done: false, value: Uint8Array.of(1) }; } } : {}),
        async next() { reads++; return { done: false, value: Uint8Array.of(1) }; },
        async return() { closes++; throw new Error("late cleanup failure"); },
      };
    } };
  } };
  await assert.rejects(input(context(fs, controller.signal), "/note")[Symbol.asyncIterator]().next(), error => error === false);
  await Promise.resolve();
  assert.equal(reads, 0);
  assert.equal(closes, 1);
});

test("asynchronous file input keeps its first iterator and awaits early-return cleanup", async () => {
  const backend = await retainedBackend();
  let streams = 0;
  let closes = 0;
  const fs: FileSystem = { ...backend, capabilities: { retainedRead: true }, readStream() {
    streams++;
    return { [Symbol.asyncIterator]: () => ({
      next: async () => ({ done: false, value: Uint8Array.of(65) }),
      async return() { await Promise.resolve(); closes++; return { done: true, value: undefined }; },
    }) };
  } };
  const source = input(context(fs), "/note");
  assert.equal(streams, 0);
  const iterator = source[Symbol.asyncIterator]();
  await iterator.next();
  await iterator.return!();
  assert.equal(streams, 1);
  assert.equal(closes, 1);
});

test("synchronous ENOTSUP before bytes falls back once after closing the stream", async () => {
  const backend = await retainedBackend();
  let closes = 0;
  let streams = 0;
  const openReadFile = backend.openReadFile!;
  const fs: FileSystem = { ...backend, capabilities: { retainedRead: true }, readStream() {
    streams++;
    return { [Symbol.asyncIterator]: () => ({
      tryNextSync(): IteratorResult<Uint8Array> | undefined { throw new FsError("ENOTSUP"); },
      next: async () => assert.fail("failed synchronous stream read again"),
      async return() { await Promise.resolve(); closes++; return { done: true, value: undefined }; },
    }) };
  }, openReadFile(path: string, options?: ReadFileOptions) {
    assert.equal(closes, 1);
    return openReadFile(path, options);
  } };
  const source = input(context(fs), "/note");
  const result = await collectBytes(source, { maxBytes: bufferLimit });
  assert.equal(new TextDecoder().decode(result), "buffered\n");
  assert.equal(streams, 1);
});

test("an ENOTSUP-shaped stream cancellation never starts fallback", async (suite) => {
  const backend = await retainedBackend();
  const controller = new AbortController();
  const failure = new FsError("ENOTSUP");
  const fs = { ...backend, capabilities: { retainedRead: true }, readStream() {
    controller.abort(failure);
    throw failure;
  } };
  const read = suite.mock.method(fs, "openReadFile");
  await assert.rejects(collectBytes(input(context(fs, controller.signal), "/note"), { maxBytes: bufferLimit }), error => error === failure);
  assert.equal(read.mock.callCount(), 0);
});

test("buffered mounted input cancels pending reads and observes late failures", async (suite) => {
  const backend = await retainedBackend();
  const controller = new AbortController();
  const failure = new Error("cancel input");
  let start!: () => void;
  const started = new Promise<void>(resolve => { start = resolve; });
  let rejectRead: ((reason: unknown) => void) | undefined;
  suite.mock.method(backend, "openReadFile", async (_path: string, options?: ReadFileOptions) => {
    assert.equal(options?.signal, controller.signal);
    start();
    return new Promise((_resolve, reject) => { rejectRead = reject; });
  });
  const fs = createMountFileSystem({ root: new MemoryFileSystem(), mounts: { "/data": backend } });
  const reading = collectBytes(input(context(fs, controller.signal), "/data/note"), { maxBytes: bufferLimit });
  const rejected = assert.rejects(reading, error => error === failure);
  try {
    const first = await Promise.race([started.then(() => "started"), reading.then(() => "finished", () => "failed")]);
    assert.equal(first, "started");
    controller.abort(failure);
    await rejected;
  } finally {
    rejectRead?.(new Error("late read failure"));
    await rejected;
  }
});
