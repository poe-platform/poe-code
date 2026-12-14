import assert from "node:assert/strict";
import test from "node:test";
import { PdfMemoryBudget, encodePng } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { toByteSource } from "safe-bash-contracts/io";
import { createWkhtmltopdfCommand, runWkhtmltopdf, wkhtmltopdfLimits, type StaticRenderer } from "./command.js";
import { createPdfAstRenderer, renderPdfAstSync } from "./pdf-renderer.js";
import { parseInvocation } from "./parser.js";
import { withResources } from "./resources.js";

const encoder = new TextEncoder();
async function fixture(memoryBudget: PdfMemoryBudget, html = "<p>Hello</p>") {
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/input.html", encoder.encode(html));
  await writeFuseFile(fs, "/output.pdf", encoder.encode("KEEP"));
  const controller = new AbortController();
  const cleanups: (() => void | Promise<void>)[] = [];
  return {
    controller, cleanups,
    context: {
      command: "wkhtmltopdf", args: ["input.html", "output.pdf"], fs, cwd: "/", env: {},
      memoryBudget, signal: controller.signal, stdin: toByteSource(""),
      stdout: { async write() {} }, stderr: { async write() {} },
      registerCleanup(cleanup: () => void | Promise<void>) { cleanups.push(cleanup); },
    },
    async output() { return new TextDecoder().decode(await readFuseFile(fs, "/output.pdf")); },
  };
}

for (const bytes of [0, 1, 100]) {
  test(`public command rejects a ${bytes}-byte shared budget and preserves output`, async () => {
    const budget = new PdfMemoryBudget(bytes), f = await fixture(budget);
    await assert.rejects(async () => createWkhtmltopdfCommand().execute(f.context), { code: "E_LIMIT" });
    assert.equal(await f.output(), "KEEP");
    assert.equal(budget.liveBytes, 0);
  });
}

test("SDK succeeds with sufficient shared memory and retires only its own reservations", async () => {
  const budget = new PdfMemoryBudget(8 * 1024 * 1024), release = budget.reserve(123);
  const f = await fixture(budget);
  assert.equal((await runWkhtmltopdf(f.context)).exitCode, 0);
  assert.ok((await f.output()).startsWith("%PDF-"));
  assert.equal(budget.liveBytes, 123);
  for (const cleanup of f.cleanups) await cleanup();
  assert.equal(budget.liveBytes, 123);
  release();
  assert.equal(budget.liveBytes, 0);
});

test("local retained limit still applies with sufficient shared memory", async () => {
  const budget = new PdfMemoryBudget(8 * 1024 * 1024), f = await fixture(budget);
  assert.deepEqual(await runWkhtmltopdf(f.context, { limits: { resources: { maxRetainedBytes: 1 } } }),
    { kind: "rejected", exitCode: 1, code: "LIMIT_EXCEEDED" });
  assert.equal(await f.output(), "KEEP");
  assert.equal(budget.liveBytes, 0);
});

const renderer = (open: StaticRenderer["open"]): StaticRenderer => ({ profile: { id: "memory-test", features: [] }, open });

test("nested work competes with live input and renderer reservations", async () => {
  const budget = new PdfMemoryBudget(1024 * 1024), f = await fixture(budget);
  const nested = await fixture(budget);
  const result = await runWkhtmltopdf(f.context, { renderer: renderer(async request => {
    assert.ok(budget.liveBytes > 0);
    assert.ok(request.memoryBudget);
    const release = request.memoryBudget.reserve(budget.maxMemoryBytes - budget.liveBytes);
    await assert.rejects(runWkhtmltopdf({ ...nested.context, memoryBudget: request.memoryBudget }), { code: "E_LIMIT" });
    assert.equal(await nested.output(), "KEEP");
    release();
    return { success: true, errorCode: 0, chunks: [encoder.encode("%PDF-test")], async close() {} };
  }) });
  assert.equal(result.exitCode, 0);
  assert.equal(budget.liveBytes, 0);
});

test("sibling invocations cannot independently spend the same shared allowance", async () => {
  const budget = new PdfMemoryBudget(1024 * 1024);
  const first = await fixture(budget), second = await fixture(budget);
  let ready!: () => void, resume!: () => void;
  const opened = new Promise<void>(resolve => { ready = resolve; });
  const paused = new Promise<void>(resolve => { resume = resolve; });
  const invocation = runWkhtmltopdf(first.context, { renderer: renderer(async request => {
    const release = request.memoryBudget!.reserve(budget.maxMemoryBytes - budget.liveBytes);
    ready();
    await paused;
    release();
    return { success: true, errorCode: 0, chunks: [encoder.encode("%PDF-test")], async close() {} };
  }) });
  await opened;
  try {
    await assert.rejects(runWkhtmltopdf(second.context), { code: "E_LIMIT" });
    assert.equal(await second.output(), "KEEP");
    assert.equal(budget.liveBytes, budget.maxMemoryBytes);
  } finally { resume(); }
  assert.equal((await invocation).exitCode, 0);
  assert.equal(budget.liveBytes, 0);
});

test("output staging rejects before publication when the renderer spends the remaining allowance", async () => {
  const budget = new PdfMemoryBudget(1024 * 1024), f = await fixture(budget);
  let closed = false;
  await assert.rejects(runWkhtmltopdf(f.context, { renderer: renderer(async request => {
    request.memoryBudget!.reserve(budget.maxMemoryBytes - budget.liveBytes);
    return { success: true, errorCode: 0, chunks: [encoder.encode("%PDF-test")], async close() { closed = true; } };
  }) }), { code: "E_LIMIT" });
  assert.equal(closed, true);
  assert.equal(await f.output(), "KEEP");
  assert.equal(budget.liveBytes, 0);
});

test("zero allowance rejects before a command-owned filesystem read allocates a buffer", async t => {
  const budget = new PdfMemoryBudget(0), f = await fixture(budget);
  const read = t.mock.method(f.context.fs, "read");
  await assert.rejects(runWkhtmltopdf(f.context), { code: "E_LIMIT" });
  assert.equal(read.mock.callCount(), 0);
  assert.equal(budget.liveBytes, 0);
});

test("built-in renderer admits HTML trees before parsing, and retires them on cancellation", async () => {
  const controller = new AbortController(), budget = new PdfMemoryBudget(8 * 1024 * 1024);
  const request = { job: parseInvocation(["input", "output"], {}), inputs: [encoder.encode("<p>text</p>".repeat(512))],
    signal: controller.signal, limits: wkhtmltopdfLimits, memoryBudget: budget };
  await assert.rejects(createPdfAstRenderer().open({ ...request, memoryBudget: new PdfMemoryBudget(request.inputs[0]!.length * 2) }), { code: "E_LIMIT" });
  const pending = createPdfAstRenderer().open(request);
  assert.ok(budget.liveBytes > request.inputs[0]!.length * 2);
  const reason = new Error("cancel HTML parsing");
  controller.abort(reason);
  await assert.rejects(pending, error => error === reason);
  assert.equal(budget.liveBytes, 0);
});

test("synchronous renderer retires its reservations when ownership of output transfers to the caller", () => {
  const budget = new PdfMemoryBudget(8 * 1024 * 1024);
  const request = { job: parseInvocation(["input", "output"], {}), inputs: [encoder.encode("<p>text</p>")],
    signal: new AbortController().signal, limits: wkhtmltopdfLimits, memoryBudget: budget };
  assert.ok(new TextDecoder().decode(renderPdfAstSync(request)).startsWith("%PDF-"));
  assert.equal(budget.liveBytes, 0);
});

test("built-in renderer failures release memory and preserve the destination", async () => {
  const budget = new PdfMemoryBudget(8 * 1024 * 1024), f = await fixture(budget, "<p>世界</p>");
  assert.equal((await runWkhtmltopdf(f.context)).exitCode, 1);
  assert.equal(await f.output(), "KEEP");
  assert.equal(budget.liveBytes, 0);
});

test("embedded PNG decoding uses the same allowance without swallowing admission failures", async () => {
  const png = encodePng({ width: 1, height: 1, data: new Uint8Array([255, 0, 0, 255]) });
  const html = `<img src="data:image/png;base64,${Buffer.from(png).toString("base64")}">`;
  for (const maximum of [128 * 1024, 8 * 1024 * 1024]) {
    const budget = new PdfMemoryBudget(maximum), f = await fixture(budget, html);
    if (maximum === 128 * 1024) {
      await assert.rejects(runWkhtmltopdf(f.context), { code: "E_LIMIT" });
      assert.equal(await f.output(), "KEEP");
    } else assert.equal((await runWkhtmltopdf(f.context)).exitCode, 0);
    assert.equal(budget.liveBytes, 0);
  }
});

test("data resources and chunk assembly share admission and release it on lease-close failure", async () => {
  const signal = new AbortController().signal;
  const tiny = new PdfMemoryBudget(3);
  await assert.rejects(withResources({ signal, memoryBudget: tiny }, async resources => {
    await resources.load("data:,abcd");
  }), { code: "E_LIMIT" });
  assert.equal(tiny.liveBytes, 0);
  for (const maximum of [7, 8]) {
    const budget = new PdfMemoryBudget(maximum), failure = new Error("close failed");
    let closed = false;
    await assert.rejects(withResources({ signal, memoryBudget: budget, vfs: async () => ({
      chunks: (async function* () { yield new Uint8Array(4); })(),
      async close() { closed = true; throw failure; },
    }) }, resources => resources.load("vfs:input")), maximum === 7 ? { code: "E_LIMIT" } : error => error === failure);
    assert.equal(closed, true);
    assert.equal(budget.liveBytes, 0);
  }
});

for (const failure of ["open", "stream", "close", "cancel", "cleanup"] as const) {
  test(`${failure} releases live reservations and preserves output`, async () => {
    const budget = new PdfMemoryBudget(1024 * 1024), f = await fixture(budget);
    const error = new Error(failure);
    let closed = 0;
    const invocation = runWkhtmltopdf(f.context, { renderer: renderer(async request => {
      assert.ok(budget.liveBytes > 0);
      request.memoryBudget!.reserve(100);
      if (failure === "open") throw error;
      return {
        success: true, errorCode: 0,
        chunks: (async function* () {
          yield encoder.encode("%PDF-first");
          assert.ok(budget.liveBytes > 100);
          if (failure === "stream") throw error;
          if (failure === "cancel") f.controller.abort(error);
          if (failure === "cleanup") void f.cleanups[0]!();
        })(),
        async close() { closed++; if (failure === "close") throw error; },
      };
    }) });
    await assert.rejects(invocation);
    assert.equal(closed, failure === "open" ? 0 : 1);
    assert.equal(await f.output(), "KEEP");
    assert.equal(budget.liveBytes, 0);
  });
}
