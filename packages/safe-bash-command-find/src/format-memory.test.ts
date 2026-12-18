import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { toByteSource, type CommandContext } from "safe-bash-contracts";
import { compileFindFormat, FindFormatBudget } from "./find-format.js";
import { createFindCommand } from "./index.js";

function fixture(format = "%p%p%p%p") {
  let live = 0, peak = 0, reservations = 0, stdout = "";
  let diagnostic: unknown;
  const controller = new AbortController();
  const decoder = new TextDecoder();
  const memoryBudget = {
    reserve(bytes: number) {
      assert.ok(Number.isSafeInteger(bytes) && bytes > 0);
      assert.ok(live + bytes <= 64 * 1024, "small formats need only bounded scratch");
      live += bytes;
      reservations++;
      peak = Math.max(peak, live);
      let released = false;
      return () => {
        assert.equal(released, false, "each reservation retires once");
        released = true;
        live -= bytes;
      };
    },
  };
  const context: CommandContext = {
    command: "find", args: ["/", "-maxdepth", "0", "-printf", format],
    cwd: "/", env: {}, fs: createMemoryFuseFileSystem(), stdin: toByteSource(""),
    signal: controller.signal, memoryBudget,
    stdout: { async write(bytes) {
      assert.ok(live >= bytes.length, "output remains admitted until the sink completes");
      assert.ok(bytes.length <= 4096);
      stdout += decoder.decode(bytes, { stream: true });
    } },
    stderr: { async write() {} },
    onInternalError(error) { diagnostic = error; },
  };
  return { context, controller, get live() { return live; }, get peak() { return peak; },
    get reservations() { return reservations; }, get stdout() { return stdout; }, get diagnostic() { return diagnostic; } };
}

test("find rejects printf memory before encoding the source or writing output", async t => {
  const run = fixture();
  const encode = t.mock.method(TextEncoder.prototype, "encode");
  const reason = { memory: "denied" };
  let attempts = 0;
  await assert.rejects(async () => {
    using budget = new FindFormatBudget({ ...run.context,
      memoryBudget: { reserve() { attempts++; throw reason; } },
    });
    await compileFindFormat("%p%p%p%p", budget);
  }, error => error === reason);
  assert.equal(attempts, 1);
  assert.equal(encode.mock.calls.filter(call => call.arguments[0] === "%p%p%p%p").length, 0);
  assert.equal(run.stdout, "");
});

test("find releases earlier reservations when source or compiled-part admission fails", async () => {
  const baseline = fixture();
  assert.equal((await createFindCommand().execute(baseline.context)).exitCode, 0);
  assert.ok(baseline.reservations >= 3, "source, parts and scratch are admitted");
  for (let denied = 2; denied <= baseline.reservations; denied++) {
    const run = fixture();
    const reason = { denied };
    let attempts = 0;
    const result = await Promise.resolve(createFindCommand().execute({ ...run.context,
      memoryBudget: { reserve(bytes) {
        if (++attempts === denied) throw reason;
        return run.context.memoryBudget!.reserve(bytes);
      } },
    })).catch(error => {
      assert.equal(error, reason);
      return { exitCode: 1 };
    });
    assert.equal(result.exitCode, 1);
    assert.equal(attempts, denied);
    assert.equal(run.stdout, "");
    assert.equal(run.live, 0);
  }
});

for (const outcome of ["success", "invalid directive", "sink failure", "compile abort", "sink abort", "compile budget", "render budget"] as const) {
  test(`find releases printf storage after ${outcome}`, async () => {
    const run = fixture();
    const reason = { outcome };
    let context = run.context;
    if (outcome === "invalid directive") context = { ...context, args: [...context.args, "-printf", "prefix%Q"] };
    if (outcome === "compile abort") context = { ...context, memoryBudget: { reserve(bytes) {
      const release = run.context.memoryBudget!.reserve(bytes);
      queueMicrotask(() => run.controller.abort(reason));
      return release;
    } } };
    if (outcome === "compile budget" || outcome === "render budget") context = { ...context,
      checkBudget() { if (outcome === "compile budget" || run.stdout.length) throw reason; },
      args: ["/", "/", "-maxdepth", "0", "-printf", "%p%p%p%p"],
    };
    if (outcome === "sink failure" || outcome === "sink abort") context = { ...context, stdout: { async write(bytes) {
      await run.context.stdout.write(bytes);
      if (outcome === "sink failure") throw reason;
      run.controller.abort(reason);
    } } };
    const result = createFindCommand().execute(context);
    if (outcome === "success" || outcome === "invalid directive") {
      assert.equal((await result).exitCode, outcome === "success" ? 0 : 2);
      assert.equal(run.stdout, outcome === "success" ? "////" : "");
    } else if (outcome === "compile abort" || outcome === "sink abort") {
      await assert.rejects(async () => result, error => error === reason);
    } else {
      const failure = await Promise.resolve(result).catch(error => {
        assert.equal(error, reason);
        return { exitCode: 1 };
      });
      assert.equal(failure.exitCode, 1);
      if (run.diagnostic !== undefined) assert.equal(run.diagnostic, reason);
    }
    assert.equal(run.live, 0);
    if (outcome !== "compile budget") assert.ok(run.peak > 0);
  });
}

test("find reuses bounded printf scratch across output much larger than the memory budget", async () => {
  const run = fixture("%p%p%p%p%p%p%p%p");
  {
    using budget = new FindFormatBudget(run.context);
    const format = await compileFindFormat("%p%p%p%p%p%p%p%p", budget);
    for (let index = 0; index < 4096; index++) await format({ display: "/", root: "/", relative: "", depth: 0 });
  }
  assert.equal(run.stdout, "/".repeat(32768));
  assert.ok(run.peak > 0 && run.peak < 16 * 1024);
  assert.equal(run.live, 0);
});

test("printf admits source bytes before copying them", async t => {
  const run = fixture();
  const reason = new Error("source denied");
  let attempts = 0;
  using budget = new FindFormatBudget({ ...run.context, memoryBudget: { reserve(bytes) {
    if (++attempts === 2) throw reason;
    return run.context.memoryBudget!.reserve(bytes);
  } } });
  const encode = t.mock.method(TextEncoder.prototype, "encode");
  await assert.rejects(compileFindFormat("%p%p%p%p", budget), error => error === reason);
  assert.equal(encode.mock.callCount(), 0);
  assert.equal(run.stdout, "");
});

test("printf charges a long literal as source plus one part", async () => {
  const run = fixture();
  const literal = "x".repeat(32768);
  {
    using budget = new FindFormatBudget(run.context);
    const render = await compileFindFormat(literal, budget);
    await render({ display: "/", root: "/", relative: "", depth: 0 });
  }
  assert.equal(run.stdout, literal);
  assert.ok(run.peak < literal.length + 16 * 1024);
  assert.equal(run.live, 0);
});

test("printf encodes basename and dirname in bounded chunks", async t => {
  const run = fixture();
  const parent = "文😀".repeat(2048), name = "é😀".repeat(2048);
  {
    using budget = new FindFormatBudget(run.context);
    const render = await compileFindFormat("%h/%f", budget);
    const encode = t.mock.method(TextEncoder.prototype, "encode");
    await render({ display: `/${parent}/${name}`, root: "/", relative: "", depth: 0 });
    assert.ok(encode.mock.calls.length > 1);
    assert.ok(encode.mock.calls.every(call => call.arguments[0]!.length <= 1024));
  }
  assert.equal(run.stdout, `/${parent}/${name}`);
  assert.ok(run.peak < 16 * 1024);
  assert.equal(run.live, 0);
});

test("printf releases partially compiled parts after cancellation", async () => {
  const run = fixture();
  const reason = new Error("compilation cancelled");
  let checks = 0;
  await assert.rejects(async () => {
    using budget = new FindFormatBudget({ ...run.context, checkBudget() {
      if (++checks === 10) run.controller.abort(reason);
    } });
    await compileFindFormat("%p".repeat(32), budget);
  }, error => error === reason);
  assert.ok(run.reservations > 2);
  assert.equal(run.stdout, "");
  assert.equal(run.live, 0);
});
