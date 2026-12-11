import { mkdirFusePath, readFuseFile, writeFuseFile, type FuseFileHandle } from "@poe-code/safe-fs/runtime-core";
import assert from "node:assert/strict";
import { setImmediate as pause } from "node:timers/promises";
import test from "node:test";
import { Shell } from "../../../src/shell/index.js";
import { createMemoryFuseFileSystem } from "../../../src/fs/memory/index.js";
import { createHtmlToMarkdownCommand, createHtmlToMarkdownCommands, htmlToMarkdownCommands } from "../../../src/commands/html-to-markdown/index.js";
import { Inputs } from "safe-bash-command-html-to-markdown/input";
import { standardCommands } from "../../../src/commands/index.js";
import { networkCommands } from "../../../src/commands/network/index.js";
import { FsError, type ByteSource, type CommandContext } from "../../../src/contracts/index.js";
import { byteChunks, convert, nativeOverride } from "./helpers.js";

test("files and repeated stdin share one cursor and preserve VFS", async () => {
  const fs = createMemoryFuseFileSystem(); await mkdirFusePath(fs, "/docs");
  await writeFuseFile(fs, "/docs/a", Buffer.from("<h1>A</h1>"));
  await writeFuseFile(fs, "/docs/-name", Buffer.from("<b>B</b>"));
  let acquired = 0;
  const source: ByteSource = { [Symbol.asyncIterator]() { acquired++; return byteChunks("<p>stdin</p>")[Symbol.asyncIterator](); } };
  const result = await convert(source, {}, { fs: fs, cwd: "/docs", args: ["a", "-", "-", "--", "-name"] });
  assert.equal(result.exitCode, 0, result.stderr); assert.equal(result.stdout, "# A\n\nstdin\n\n**B**\n"); assert.equal(acquired, 1);
  assert.equal(Buffer.from(await readFuseFile(fs, "/docs/a")).toString(), "<h1>A</h1>");
});
test("native reads retain the same owned operation signal and bounded requests", async () => {
  const original = createMemoryFuseFileSystem(); const controller = new AbortController();
  await writeFuseFile(original, "/a", Buffer.from("<p>x</p>"));
  await writeFuseFile(original, "/b", Buffer.from("<p>x</p>"));
  const calls: number[] = [];
  const operationSignals = new Map<FuseFileHandle, AbortSignal>();
  let closed = 0;
  const fs = nativeOverride(original, {
    async open(...args) {
      const signal = args[1]?.signal;
      assert.ok(signal instanceof AbortSignal); assert.notEqual(signal, controller.signal);
      assert.equal(signal.aborted, false);
      const handle = await original.open(...args);
      assert.equal(operationSignals.has(handle), false);
      operationSignals.set(handle, signal);
      return handle;
    },
    async openSnapshot(...args) {
      const signal = args[1]?.signal;
      assert.ok(signal instanceof AbortSignal); assert.notEqual(signal, controller.signal);
      assert.equal(signal.aborted, false);
      const handle = await original.openSnapshot!(...args);
      assert.equal(operationSignals.has(handle), false);
      operationSignals.set(handle, signal);
      return handle;
    },
    async read(...args) {
      if (args[2] === 0n) calls.push(args[3]);
      assert.equal(args[4]?.signal, operationSignals.get(args[1]));
      return original.read(...args);
    },
    async release(...args) {
      assert.equal(operationSignals.delete(args[1]), true);
      closed++;
      await original.release(...args);
    },
  });
  const result = await convert("", { limits: { maxInputBytes: 16 } }, { fs, signal: controller.signal, args: ["a", "b"] });
  assert.equal(result.exitCode, 0); assert.equal(result.stdout, "x\n\nx\n"); assert.deepEqual(calls, [16384, 16384]);
  assert.equal(controller.signal.aborted, false);
  assert.equal(closed, 2);
  assert.equal(operationSignals.size, 0);
  const reason = new Error("cancel native HTML input");
  const cancelling = nativeOverride(fs, { async read(...args) {
    controller.abort(reason);
    assert.equal(args[4]?.signal?.aborted, true);
    assert.equal(args[4]?.signal?.reason, reason);
    return fs.read(...args);
  } });
  await assert.rejects(convert("", {}, { fs: cancelling, signal: controller.signal, args: ["a"] }), error => error === reason);
  assert.equal(closed, 3);
  assert.equal(operationSignals.size, 0);
});
test("missing file produces status1 and leaves previous output explicit", async () => {
  const fs = createMemoryFuseFileSystem(); await writeFuseFile(fs, "/a", Buffer.from("<p>A</p>"));
  const result = await convert("", {}, { fs: fs, args: ["/a", "/missing"] });
  assert.equal(result.exitCode, 1); assert.equal(result.stdout, "A\n"); assert.match(result.stderr, /html-to-markdown:/u);
});
test("borrowed byteOffset chunks copied before next/finalization", async () => {
  const chunks = ["<p>aa", "bb</p>"];
  const backing = Buffer.alloc(32); let index = 0;
  const source: ByteSource = { [Symbol.asyncIterator]() { return { async next() {
    backing.fill(120);
    if (index === chunks.length) return { done: true, value: undefined };
    const chunk = chunks[index++]!; backing.write(chunk, 5); return { done: false, value: backing.subarray(5, 5 + Buffer.byteLength(chunk)) };
  } }; } };
  assert.equal((await convert(source)).stdout, "aabb\n");
});
test("preabort does not acquire resources and preserves reason identity", async () => {
  const controller = new AbortController(), reason = { reason: "preabort" }; controller.abort(reason);
  let acquired = 0;
  await assert.rejects(convert({ [Symbol.asyncIterator]() { acquired++; throw new Error("unexpected"); } }, {}, { signal: controller.signal }), error => error === reason);
  assert.equal(acquired, 0);
});
test("registration rejection occurs before acquisition", async () => {
  let acquired = 0;
  const reason = new Error("closing scope");
  const internalErrors: unknown[] = [];
  const result = await convert({ [Symbol.asyncIterator]() { acquired++; throw new Error("unexpected"); } }, {}, {
    registerCleanup: () => { throw reason; }, onInternalError(error) { internalErrors.push(error); },
  });
  assert.equal(result.exitCode, 1); assert.equal(acquired, 0); assert.equal(result.stderr, "html-to-markdown: internal error\n");
  assert.equal(internalErrors.length, 1); assert.equal(internalErrors[0], reason);
});
test("pending read cancels and iterator return executes exactly once", async () => {
  const controller = new AbortController(), reason = { reason: "read abort" }; let returned = 0;
  let started!: () => void; const ready = new Promise<void>(resolve => { started = resolve; });
  const source: ByteSource = { [Symbol.asyncIterator]() { return {
    next: () => { started(); return new Promise(resolve => { controller.signal.addEventListener("abort", () => resolve({ done: true, value: undefined }), { once: true }); }); },
    return: async () => { returned++; return { done: true, value: undefined }; },
  }; } };
  const promise = convert(source, {}, { signal: controller.signal }); await ready; controller.abort(reason);
  await assert.rejects(promise, error => error === reason); assert.equal(returned, 1);
});
test("large single chunk yields for cancellation without publishing output", async () => {
  const controller = new AbortController(), reason = new Error("CPU cancel"); let output = 0;
  const promise = convert("<p>" + "x".repeat(100_000) + "</p>", {}, { signal: controller.signal, stdout: { write: async () => { output++; } } });
  await pause(); controller.abort(reason);
  await assert.rejects(promise, error => error === reason); assert.equal(output, 0);
});
test("producer failure stays primary over finalization failure", async () => {
  const reason = new Error("primary producer failure");
  const internalErrors: unknown[] = [];
  const source: ByteSource = { [Symbol.asyncIterator]() { return {
    async next() { throw reason; },
    async return() { throw new Error("secondary cleanup failure"); },
  }; } };
  const result = await convert(source, {}, { onInternalError(error) { internalErrors.push(error); } });
  assert.equal(result.exitCode, 1); assert.equal(result.stderr, "html-to-markdown: internal error\n"); assert.doesNotMatch(result.stderr, /secondary cleanup/u);
  assert.equal(internalErrors.length, 1); assert.equal(internalErrors[0], reason);
});
test("output awaits backpressure and cancellation does not publish later chunks", async () => {
  const controller = new AbortController(), reason = new Error("sink abort"); let writes = 0;
  let release!: () => void, started!: () => void;
  const blocked = new Promise<void>(resolve => { release = resolve; }); const ready = new Promise<void>(resolve => { started = resolve; });
  const promise = convert("a".repeat(12_000), {}, { signal: controller.signal, stdout: { async write() { writes++; started(); await blocked; } } });
  await ready; await pause(); assert.equal(writes, 1); controller.abort(reason);
  await assert.rejects(promise, error => error === reason); release(); await pause(); assert.equal(writes, 1);
});
test("sink rejection stops output and is not returned as success", async () => {
  let writes = 0;
  const result = await convert("a".repeat(12_000), {}, { stdout: { async write() { writes++; throw new FsError("EPIPE"); } } });
  assert.equal(result.exitCode, 1); assert.equal(writes, 1);
});
test("help does not read input, unknown options do not masquerade as success", async () => {
  const source = { [Symbol.asyncIterator]() { throw new Error("unexpected acquisition"); } };
  assert.equal((await convert(source, {}, { args: ["--help"] })).exitCode, 0);
  assert.equal((await convert(source, {}, { args: ["--version"] })).exitCode, 0);
  assert.equal((await convert(source, {}, { args: ["--arbitrary"] })).exitCode, 2);
});
test("standalone registration and actual VFS pipeline", async () => {
  const fs = createMemoryFuseFileSystem(); const shell = new Shell({ fs: fs }).use(standardCommands()).use(htmlToMarkdownCommands());
  try {
    const result = await shell.exec("printf '<h1>Release</h1><p>ready</p>' | html-to-markdown | cat > /result");
    assert.equal(result.exitCode, 0, result.stderr); assert.equal(Buffer.from(await readFuseFile(fs, "/result")).toString(), "# Release\n\nready\n");
    assert.deepEqual(createHtmlToMarkdownCommands().map(command => command.name), ["html-to-markdown"]);
  } finally { await shell.dispose(); }
});

test("explicit curl companion pipeline fetches only through injected authorized transport", async () => {
  const fs = createMemoryFuseFileSystem(); const seen: string[] = [], approved: string[] = []; let disposed = 0;
  const shell = new Shell({ fs: fs }).use(standardCommands()).use(htmlToMarkdownCommands()).use(networkCommands({
    authorize: request => { approved.push(request.url); return request.url === "https://page.test/document"; },
    transport: async request => {
      seen.push(request.url);
      return { status: 200, statusText: "OK", headers: [["content-type", "text/html"]], body: byteChunks('<h1>Docs</h1><img src="https://image.test/x" alt="logo"><script src="https://script.test/x">bad</script>'), async dispose() { disposed++; } };
    },
  }));
  try {
    const result = await shell.exec("curl https://page.test/document | html-to-markdown > /doc.md");
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(Buffer.from(await readFuseFile(fs, "/doc.md")).toString(), "# Docs\n\n![logo](<https://image.test/x>)\n");
    assert.deepEqual(seen, ["https://page.test/document"]); assert.deepEqual(approved, seen); assert.equal(disposed, 1);
  } finally { await shell.dispose(); }
});

test("normal downstream head closes a finite conversion pipeline", async () => {
  const shell = new Shell({ fs: (createMemoryFuseFileSystem()) }).use(standardCommands()).use(htmlToMarkdownCommands());
  try {
    const result = await shell.exec("html-to-markdown | head -n 1", { stdin: "<h1>first</h1>" + "<p>later</p>".repeat(1000) });
    assert.equal(result.exitCode, 0, result.stderr); assert.equal(result.stdout, "# first\n");
  } finally { await shell.dispose(); }
});

function gate() {
  let resolve!: () => void;
  const promise = new Promise<void>(accept => { resolve = accept; });
  return { promise, resolve };
}

const cleanupCases: { name: string; inputFailure?: { reason: unknown }; outputFailure?: { reason: unknown } }[] = [
  { name: "both succeed" },
  { name: "input alone fails", inputFailure: { reason: new Error("input close") } },
  { name: "output alone fails", outputFailure: { reason: new Error("output close") } },
  ...[new Error("first close"), undefined, null, false, 0, ""].map(reason => ({
    name: `both fail with first=${String(reason)}`, inputFailure: { reason }, outputFailure: { reason: new Error("second close") },
  })),
];

for (const scenario of cleanupCases) {
  test(`direct execution cleanup: ${scenario.name}`, async context => {
    const started = gate(), release = gate();
    context.after(() => { release.resolve(); });
    const events: string[] = [];
    const document = Inputs.prototype.document;
    context.mock.method(Inputs.prototype, "document", function (this: Inputs, ...args: Parameters<Inputs["document"]>) {
      const close = this.close;
      context.mock.method(this, "close", async () => {
        await close();
        events.push("input closed");
        if (scenario.inputFailure) throw scenario.inputFailure.reason;
      });
      this.context.registerCleanup!(async () => {
        events.push("output closing");
        started.resolve();
        await release.promise;
        events.push("output closed");
        if (scenario.outputFailure) throw scenario.outputFailure.reason;
      });
      return document.apply(this, args);
    });
    const stdout: Uint8Array[] = [];
    const commandContext: CommandContext = {
      command: "html-to-markdown", args: [], stdin: byteChunks("<p>text</p>"),
      stdout: { async write(bytes) { stdout.push(bytes.slice()); } }, stderr: { async write() { assert.fail("unexpected diagnostic"); } },
      cwd: "/", env: {}, fs: createMemoryFuseFileSystem(), signal: new AbortController().signal,
    };
    let settled = false;
    const pending = Promise.resolve(createHtmlToMarkdownCommand().execute(commandContext)).finally(() => { settled = true; });
    const expected = scenario.inputFailure ?? scenario.outputFailure;
    const checked = expected ? assert.rejects(pending, error => Object.is(error, expected.reason)) : pending;
    try {
      await started.promise;
      assert.equal(settled, false);
      assert.deepEqual(events, ["input closed", "output closing"]);
    } finally { release.resolve(); }
    const result = await checked;
    if (!expected) assert.deepEqual(result, { exitCode: 0 });
    assert.deepEqual(events, ["input closed", "output closing", "output closed"]);
    assert.equal(Buffer.concat(stdout).toString(), "text\n");
  });
}

for (const primary of ["producer", "diagnostic", "cancel"] as const)
  for (const reason of [new Error(`primary ${primary}`), undefined, null, false, 0, ""]) {
  test(`direct execution preserves ${primary} ${String(reason)} while awaiting both failing cleanups`, async context => {
    const controller = new AbortController();
    const started = gate(), release = gate();
    context.after(() => { release.resolve(); });
    const events: string[] = [], diagnostics: Uint8Array[] = [];
    const internalErrors: unknown[] = [];
    const document = Inputs.prototype.document;
    context.mock.method(Inputs.prototype, "document", function (this: Inputs, ...args: Parameters<Inputs["document"]>) {
      const close = this.close;
      context.mock.method(this, "close", async () => {
        await close(); events.push("input closed"); throw new Error("input close");
      });
      this.context.registerCleanup!(async () => {
        events.push("output closing"); started.resolve(); await release.promise;
        events.push("output closed"); throw new Error("output close");
      });
      return document.apply(this, args);
    });
    const source: ByteSource = { [Symbol.asyncIterator]() { return {
      async next() {
        if (primary === "cancel") controller.abort(reason);
        throw primary === "producer" ? reason : new Error("primary producer");
      },
      async return() { events.push("iterator returned"); return { done: true, value: undefined }; },
    }; } };
    const commandContext: CommandContext = {
      command: "html-to-markdown", args: [], stdin: source,
      stdout: { async write() { assert.fail("unexpected output"); } },
      stderr: { async write(bytes) { if (primary === "diagnostic") throw reason; diagnostics.push(bytes.slice()); } },
      onInternalError(error) { internalErrors.push(error); },
      cwd: "/", env: {}, fs: createMemoryFuseFileSystem(), signal: controller.signal,
    };
    let settled = false;
    const pending = Promise.resolve(createHtmlToMarkdownCommand().execute(commandContext)).finally(() => { settled = true; });
    const checked = primary === "producer" ? pending : assert.rejects(pending,
      error => Object.is(error, primary === "cancel" ? controller.signal.reason : reason));
    try { await started.promise; assert.equal(settled, false); }
    finally { release.resolve(); }
    const result = await checked;
    if (primary === "producer") {
      assert.deepEqual(result, { exitCode: 1 });
      assert.equal(Buffer.concat(diagnostics).toString(), "html-to-markdown: internal error\n");
      assert.equal(internalErrors.length, 1); assert.equal(internalErrors[0], reason);
    }
    if (primary === "cancel") {
      assert.deepEqual(events.toSorted(), ["input closed", "iterator returned", "output closed", "output closing"]);
      assert.ok(events.indexOf("iterator returned") < events.indexOf("input closed"));
      assert.ok(events.indexOf("output closing") < events.indexOf("output closed"));
    } else assert.deepEqual(events, ["iterator returned", "input closed", "output closing", "output closed"]);
  });
}
