import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { toByteSource, type CommandContext } from "safe-bash-contracts";
import { createByteDirectoryReader } from "safe-bash-io-engine/commands/directory-admission";
import { compileFindExpression, type Entry } from "./expression.js";
import { createFindCommand } from "./index.js";

const entry: Entry = { path: "/", display: "/", root: "/", relative: "", depth: 0,
  type: "directory", name: "/", symlink: false, prune: false };
function context(args: string[], overrides: Partial<CommandContext> = {}): CommandContext {
  return { command: "find", args, cwd: "/", env: {}, fs: createMemoryFuseFileSystem(),
    stdin: toByteSource(""), signal: new AbortController().signal,
    stdout: { async write() { assert.fail("unexpected action"); } },
    stderr: { async write() {} }, ...overrides };
}
const compile = async (ctx: CommandContext) => {
  const expression = await compileFindExpression(ctx,
    async () => { assert.fail("unexpected execution"); }, createByteDirectoryReader());
  assert.ok(expression);
  return expression;
};

for (const hook of ["work", "memory", "abort"] as const) {
  test(`expression rejects ${hook} before filesystem or action work`, async t => {
    const denied = new Error(hook);
    const ctx = context(["/a", "-true", "-true", "-true", "-newer", "/reference", "-print"],
      hook === "work" ? { checkBudget() { throw denied; } }
        : hook === "memory" ? { memoryBudget: { reserve() { throw denied; } } }
        : { signal: AbortSignal.abort(denied) });
    const lookup = t.mock.method(ctx.fs, "lookup", async () => { assert.fail("unexpected lookup"); });
    await assert.rejects(compile(ctx), error => error === denied);
    assert.equal(lookup.mock.callCount(), 0);
  });
}

for (const failure of ["success", "syntax", "reference", "action", "abort"] as const) {
  test(`expression ownership is released exactly once after ${failure}`, async () => {
    let held = 0, reserved = 0, released = 0;
    const abort = new AbortController();
    const args = failure === "syntax" ? ["/", "("] : failure === "reference" ? ["/", "-newer", "/missing"]
      : failure === "action" ? ["/", "-maxdepth", "0", "-print"] : ["/", "-maxdepth", "0", "-true"];
    const ctx = context(args, { signal: abort.signal,
      memoryBudget: { reserve(bytes) { held += bytes; reserved++; return () => { held -= bytes; released++; }; } },
      stdout: { async write() { if (failure === "action") throw new Error("write failed"); } },
    });
    if (failure === "abort") {
      await using expression = await compile(ctx);
      assert.ok(held > 0);
      abort.abort(new Error("stopped"));
      await assert.rejects(async () => expression.evaluate(entry), /stopped/);
    } else {
      await createFindCommand().execute(ctx);
    }
    assert.ok(reserved > 0);
    assert.equal(held, 0);
    assert.equal(released, reserved);
  });
}

test("evaluation checks owning work budget before actions", async () => {
  let denied = false;
  const reason = new Error("work denied");
  await using expression = await compile(context(["/", "-true", "-print"], {
    checkBudget() { if (denied) throw reason; },
  }));
  denied = true;
  await assert.rejects(async () => expression.evaluate(entry), error => error === reason);
});

for (const shape of ["and", "not", "group"] as const) {
  test(`deep ${shape} expressions compile and evaluate without recursive stack growth`, async () => {
    const count = 12000;
    const args = shape === "and" ? Array<string>(count).fill("-true")
      : shape === "not" ? [...Array<string>(count).fill("!"), "-true"]
      : [...Array<string>(count).fill("("), "-true", ...Array<string>(count).fill(")")];
    await using expression = await compile(context(["/", ...args]));
    assert.equal(await expression.evaluate(entry), true);
  });
}

test("large expression evaluation yields for cancellation", async () => {
  const abort = new AbortController();
  await using expression = await compile(context(["/", ...Array<string>(12000).fill("-true")], { signal: abort.signal }));
  const timer = setImmediate(() => abort.abort(new Error("cancel evaluation")));
  try { await assert.rejects(async () => expression.evaluate(entry), /cancel evaluation/); }
  finally { clearImmediate(timer); }
});

test("root parsing uses linear indexed work without shifting arrays", async () => {
  const original = Array.prototype.shift;
  let shifted = 0;
  Array.prototype.shift = function(this: unknown[]) {
    shifted += Math.max(0, this.length - 1);
    return original.call(this);
  };
  try {
  const work: number[] = [];
  for (const count of [4, 8]) {
    let checks = 0;
    const args = Array.from({ length: count }, (_, i) => `/root${i}`);
    await using expression = await compile(context(args, { checkBudget() { checks++; } }));
    assert.deepEqual(expression.roots, args);
    work.push(checks);
  }
  assert.equal(shifted, 0);
  assert.ok(work[0]! > 0 && work[1]! <= work[0]! * 2);
  } finally { Array.prototype.shift = original; }
});

test("a pre-aborted plain boolean expression does no admission", async () => {
  const reason = new Error("already stopped");
  await assert.rejects(compile(context(["/a", "-true", "-true", "-true"], {
    signal: AbortSignal.abort(reason), memoryBudget: { reserve() { assert.fail("unexpected reservation"); } },
  })), error => error === reason);
});

test("compilation releases admitted state when work is denied", async () => {
  let held = 0;
  const reason = new Error("compile budget");
  await assert.rejects(compile(context(["/", "-true"], {
    memoryBudget: { reserve(bytes) { held += bytes; return () => { held -= bytes; }; } },
    checkBudget() { if (held) throw reason; },
  })), error => error === reason);
  assert.equal(held, 0);
});

test("compilation yields and releases admitted state on cancellation", async () => {
  const abort = new AbortController();
  let held = 0;
  let timer: ReturnType<typeof setImmediate> | undefined;
  try {
    await assert.rejects(compile(context(["/", ...Array<string>(12000).fill("!") , "-true"], {
      signal: abort.signal,
      memoryBudget: { reserve(bytes) {
        held += bytes;
        timer = setImmediate(() => abort.abort(new Error("cancel compile")));
        return () => { held -= bytes; };
      } },
    })), /cancel compile/);
    assert.equal(held, 0);
  } finally { if (timer) clearImmediate(timer); }
});

test("debug tree streams the same precedence and short-circuit structure", async () => {
  let debug = "";
  await using expression = await compile(context(["-D", "tree", "/", "!", "(", "-true", "-o", "-false", ")", ",", "-true"], {
    stderr: { async write(bytes) { debug += new TextDecoder().decode(bytes); } },
  }));
  assert.equal(debug, 'find: virtual expression tree (evaluation order; no optimizer)\nAND(LIST(NOT(OR(["-true"], ["-false"])), ["-true"]), implicit -print)\n');
  assert.equal(await expression.evaluate(entry), true);
});

test("deep debug trees use bounded writes and release all state", async () => {
  let bytes = 0, held = 0;
  const count = 6000;
  {
    await using expression = await compile(context(["-D", "tree", "/", ...Array<string>(count).fill("-true")], {
      memoryBudget: { reserve(size) { held += size; return () => { held -= size; }; } },
      stderr: { async write(chunk) { assert.ok(chunk.length <= 4096); bytes += chunk.length; } },
    }));
    assert.equal(await expression.evaluate(entry), true);
  }
  assert.equal(held, 0);
  assert.ok(bytes > count * 9 && bytes < count * 20);
});

test("budget denial after an action prevents later roots and queued execution", async () => {
  let denied = false, prints = 0, executes = 0;
  const reason = new Error("stop after action");
  await assert.rejects(async () => createFindCommand().execute(context(["/", "/missing", "-maxdepth", "0",
    "-exec", "probe", "{}", "+", ",", "-print", ",", "-print"], {
    checkBudget() { if (denied) throw reason; },
    stdout: { async write() { prints++; denied = true; } },
    async invoke() { executes++; return { exitCode: 0 }; },
  })), error => error === reason);
  assert.equal(prints, 1);
  assert.equal(executes, 0);
});

test("debug token chunks preserve JSON escaping across surrogate boundaries", async () => {
  const argument = 'x'.repeat(1023) + '😀\n\t"\\' + '\ud800' + 'é'.repeat(5000);
  const decoder = new TextDecoder();
  let debug = "";
  await using ignoredExpression = await compile(context(["-D", "tree", "/", "-exec", "probe", argument, ";"], {
    stderr: { async write(bytes) { assert.ok(bytes.length <= 4096); debug += decoder.decode(bytes, { stream: true }); } },
  }));
  debug += decoder.decode();
  assert.equal(debug, `find: virtual expression tree (evaluation order; no optimizer)\n${JSON.stringify(["-exec", "probe", argument, ";"])}\n`);
});
