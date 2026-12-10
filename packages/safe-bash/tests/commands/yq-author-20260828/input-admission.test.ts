import { type FuseFileSystem, type FuseInode, writeFuseFile } from "@poe-code/safe-fs/runtime-core";

import assert from "node:assert/strict";
import { test } from "node:test";
import { type ByteSource, type CommandContext, type InvocationCleanup } from "../../../src/contracts/index.js";

import { createMemoryFuseFileSystem } from "../../../src/fs/memory/index.js";
import { defaultJqLimits } from "../../../src/commands/structured/limits.js";
import { createYqQuerySession } from "../../../src/commands/structured/query-core.js";
import { yqCaps } from "safe-bash-command-yq/accounting";
import { createYqCommand } from "safe-bash-command-yq/query";

function syntheticChunk(text: string, admittedBytes: number): Uint8Array {
  const chunk = Buffer.from(text);
  Object.defineProperty(chunk, "byteLength", { value: admittedBytes });
  return chunk;
}

async function run(overrides: Partial<CommandContext> = {}) {
  let stdout = "";
  let stderr = "";
  const context: CommandContext = {
    command: "yq", args: ["-o", "json", "-c", "."],
    stdin: (async function* () { yield Buffer.from("1\n"); })(),
    stdout: { async write(chunk) { stdout += new TextDecoder().decode(chunk); } },
    stderr: { async write(chunk) { stderr += new TextDecoder().decode(chunk); } },
    cwd: "/", env: {}, fs: overrides.fs ?? createMemoryFuseFileSystem(), signal: new AbortController().signal,
    ...overrides,
  };
  const result = await createYqCommand().execute(context);
  return { status: result.exitCode, stdout, stderr };
}

test("yq and jq resource quotas default to unlimited", () => {
  assert.deepEqual(yqCaps, {
    maxArgvEntries: Infinity, maxArgvUtf8Bytes: Infinity, maxVfsOperandPathBytes: Infinity,
    maxInputBytes: Infinity, maxDocumentBytes: Infinity, maxValueBytes: Infinity,
    maxScalarBytes: Infinity, maxQuerySourceBytes: Infinity, maxDepth: Infinity, maxAstDepth: Infinity,
    maxSteps: Infinity, maxResults: Infinity, maxCollectionSize: Infinity,
    maxDocuments: Infinity, maxAnchorsPerDocument: Infinity, maxAliasReferences: Infinity,
    maxSourceLines: Infinity, maxDocumentNodes: Infinity, maxOutputBytes: Infinity, diagnosticReserveBytes: Infinity,
    stdoutCapBytes: Infinity, maxDisplayedFilenameBytes: Infinity,
  });
  assert.deepEqual(defaultJqLimits, {
    maxInputBytes: Infinity, maxValueBytes: Infinity, maxOutputBytes: Infinity,
    maxSourceBytes: Infinity, maxDepth: Infinity, maxAstDepth: Infinity, maxSteps: Infinity,
    maxResults: Infinity, maxCollectionSize: Infinity,
  });
});

for (const admissions of [[16_000_000], [8_000_000, 7_999_999, 1]]) {
  test(`yq numeric admission accepts bytes above the former cap: ${admissions.join("+")}`, async () => {
    const session = createYqQuerySession({ signal: new AbortController().signal });
    try {
      for (const bytes of admissions) session.ownedWork.admitInputBytes(bytes);
      session.ownedWork.admitInputBytes(1);
      session.ownedWork.admitInputBytes(0);
    } finally { await session.close(); }
  });
}

test("yq numeric admission rejects invalid counts on a fresh session", async () => {
  const session = createYqQuerySession({ signal: new AbortController().signal });
  try {
    for (const count of [-1, 0.5, Infinity, NaN, Number.MAX_SAFE_INTEGER + 1]) {
      assert.throws(() => session.ownedWork.admitInputBytes(count), RangeError);
    }
    session.ownedWork.admitInputBytes(16_000_001);
  } finally { await session.close(); }
});

test("yq cumulative native file input above the former cap retains owned copies", async context => {
  const first = syntheticChunk("1\n", 8_000_000);
  const second = syntheticChunk("2\n", 8_000_000);
  const third = syntheticChunk("3\n", 1);
  const chunks = new Map([["first", first], ["second", second], ["third", third]]);
  const copied: Uint8Array[] = [];
  const opened: string[] = [];
  let closed = 0;
  const memory = createMemoryFuseFileSystem();
  for (const name of chunks.keys()) await writeFuseFile(memory, `/${name}`, new Uint8Array());
  const fs = memory;
  const contents = new Map<FuseInode, Uint8Array>();
  const lookup = fs.lookup.bind(fs);
  context.mock.method(fs, "lookup", async (...args: Parameters<typeof lookup>) => {
    const entry = await lookup(...args);
    const name = Buffer.from(args[1]).toString();
    const chunk = chunks.get(name);
    assert.ok(chunk, "must only open requested operands");
    opened.push(name);
    contents.set(entry.ino, chunk);
    return entry;
  });
  context.mock.method(fs, "read", async (...[ino, _fh, offset]: Parameters<FuseFileSystem["read"]>) => offset === 0n ? contents.get(ino)! : new Uint8Array());
  const release = fs.release.bind(fs);
  context.mock.method(fs, "release", async (...args: Parameters<typeof release>) => { closed++; await release(...args); });
  context.mock.method(globalThis, "Uint8Array", new Proxy(Uint8Array, {
    construct(target, args, newTarget) {
      if (typeof args[0] === "number" && args[0] > 64 * 1024) assert.fail("unexpected large allocation");
      if (args[0] === first || args[0] === second || args[0] === third) copied.push(args[0]);
      return Reflect.construct(target, args, newTarget);
    },
  }));
  const result = await run({ fs, args: ["-o", "json", "-c", ".", "/first", "/second", "/third"] });
  assert.deepEqual(result, { status: 0, stdout: "1\n2\n3\n", stderr: "" });
  assert.deepEqual(opened, ["first", "second", "third"]);
  assert.deepEqual(copied, [first, second, third]);
  assert.equal(closed, 3);
});

test("yq owns a synthetic first chunk above the former cap and closes stdin", async context => {
  const rejected = syntheticChunk("1\n", 16_000_001);
  let copies = 0;
  let closed = 0;
  context.mock.method(globalThis, "Uint8Array", new Proxy(Uint8Array, {
    construct(target, args, newTarget) {
      if (args[0] === rejected) copies++;
      return Reflect.construct(target, args, newTarget);
    },
  }));
  const stdin: ByteSource = (async function* () {
    try { yield rejected; }
    finally { closed++; }
  })();
  const result = await run({ stdin });
  assert.equal(result.status, 0);
  assert.equal(result.stderr, "");
  assert.equal(result.stdout, "1\n");
  assert.equal(copies, 1);
  assert.equal(closed, 1);
});

test("yq retains owned Buffer views across producer reuse and EOF mutation", async () => {
  const stdin = (async function* () {
    const scratch = Buffer.alloc(9);
    scratch.set(Buffer.from("a: 1\n---\n"));
    yield scratch.subarray(0, 9);
    scratch.fill(0);
    scratch.set(Buffer.from("b: 2\n"));
    yield scratch.subarray(0, 5);
    scratch.fill(0x78);
  })();
  assert.deepEqual(await run({ stdin }), { status: 0, stdout: '{"a":1}\n{"b":2}\n', stderr: "" });
});

for (const [name, input, expected] of [
  ["UTF-8", '"🙂"\n', '"🙂"\n'],
  ["CRLF directives aliases and empty documents", "%YAML 1.2\r\n---\r\n[&a one, *a]\r\n...\r\n---\r\n", '["one","one"]\nnull\n'],
  ["indented scalar markers", "|-\n  ---\n  ...\n", '"---\\n..."\n'],
] as const) {
  test(`yq tiny reused one-byte producer preserves ${name}`, async () => {
    const stdin = (async function* () {
      const scratch = Buffer.alloc(1);
      for (const byte of Buffer.from(input)) { scratch[0] = byte; yield scratch; }
      scratch[0] = 0;
    })();
    assert.deepEqual(await run({ stdin }), { status: 0, stdout: expected, stderr: "" });
  });
}

test("yq malformed UTF-8 still returns its finite input diagnostic", async () => {
  const result = await run({ stdin: (async function* () { yield Uint8Array.of(0xff); })() });
  assert.equal(result.status, 5);
  assert.ok(result.stderr.includes("INPUT_INVALID_UTF8"), result.stderr);
  assert.equal(result.stdout, "");
});

for (const reason of [false, null]) {
  test(`yq cancellation retains caller reason and idempotent cleanup: ${reason}`, async () => {
    const controller = new AbortController();
    const cleanups: InvocationCleanup[] = [];
    let closed = 0;
    const stdin = (async function* () {
      try { yield Buffer.from("1\n"); controller.abort(reason); }
      finally { closed++; }
    })();
    await assert.rejects(run({ stdin, signal: controller.signal, registerCleanup: cleanup => cleanups.push(cleanup) }), failure => failure === reason);
    for (const cleanup of cleanups) { await cleanup(); await cleanup(); }
    assert.equal(cleanups.length, 1);
    assert.equal(closed, 1);
  });
}
