import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs/fs/memory";
import { type ByteSource, type CommandContext } from "safe-bash-contracts";
import { createSortCommand } from "./index.js";

function context(stdin: ByteSource, signal = new AbortController().signal): CommandContext & { output: Uint8Array[] } {
  const output: Uint8Array[] = [];
  return {
    command: "sort", args: [], fs: createMemoryFuseFileSystem(), cwd: "/", env: { LC_ALL: "C" },
    stdin, signal, output,
    stdout: { async write(bytes) { output.push(new Uint8Array(bytes)); } },
    stderr: { async write() { assert.fail("unexpected diagnostic"); } },
  };
}

for (const mode of ["packed", "records", "large record"]) for (const fallback of [false, true]) {
  test(`empty input pulls service queued cancellation (${mode}, ${fallback ? "timer with frozen clock" : "immediate"})`, async t => {
    if (fallback) {
      const immediate = Object.getOwnPropertyDescriptor(globalThis, "setImmediate")!;
      Object.defineProperty(globalThis, "setImmediate", { value: undefined, configurable: true });
      t.after(() => Object.defineProperty(globalThis, "setImmediate", immediate));
      t.mock.method(Date, "now", () => 0);
      t.mock.method(performance, "now", () => 0);
    }
    const controller = new AbortController();
    const reason = fallback ? false : new Error("stop empty input");
    const empty = new Uint8Array();
    let pulls = 0, returned = 0, pullsAtAbort = 0, outstanding = 0;
    let prefix = mode === "large record";
    const stdin: ByteSource = { [Symbol.asyncIterator]() { return {
      async next() {
        if (prefix) {
          prefix = false;
          return { done: false, value: new Uint8Array(16 * 1024).fill(97) };
        }
        assert.equal(outstanding++, 0, "input pulls must remain sequential");
        if (++pulls === 1) {
          const abort = () => { pullsAtAbort = pulls; controller.abort(reason); };
          if (fallback) {
            const timer = setTimeout(abort, 0);
            t.after(() => clearTimeout(timer));
          } else {
            const immediate = setImmediate(abort);
            t.after(() => clearImmediate(immediate));
          }
        }
        await Promise.resolve();
        outstanding--;
        if (pulls <= 8192) return { done: false, value: empty };
        if (pulls === 8193) return { done: false, value: new TextEncoder().encode("b\na\n") };
        return { done: true, value: undefined };
      },
      async return() { returned++; return { done: true, value: undefined }; },
    }; } };
    const ctx = context(stdin, controller.signal);
    const outcome = await Promise.resolve(createSortCommand().execute({ ...ctx, args: mode === "records" ? ["-k1"] : [] })).then(
      result => ({ result }), error => ({ error }),
    );
    assert.deepEqual(outcome, { error: reason });
    assert.ok(pullsAtAbort > 0 && pullsAtAbort <= 4096, `cancellation ran after ${pullsAtAbort} pulls`);
    assert.equal(pulls, pullsAtAbort, "no pulls after cancellation");
    assert.equal(returned, 1, "unfinished input must be retired once");
    assert.equal(outstanding, 0);
    assert.deepEqual(ctx.output, []);
  });
}

for (const args of [[], ["-k1"]]) for (const payload of ["", "b\na\n"]) {
  test(`empty chunks preserve byte and record admission (${args.join(" ") || "packed"}, ${payload ? "mixed input" : "empty input"})`, async () => {
    const empty = new Uint8Array();
    const stdin = (async function* () {
      for (let index = 0; index < 5000; index++) yield empty;
      for (const byte of new TextEncoder().encode(payload)) {
        yield Uint8Array.of(byte);
        yield empty;
      }
    })();
    const ctx = context(stdin);
    const result = await createSortCommand({ limits: {
      maxInputBytes: payload.length, maxRecords: payload ? 2 : 0,
    } }).execute({ ...ctx, args });
    assert.equal(result.exitCode, 0);
    assert.equal(Buffer.concat(ctx.output).toString(), payload ? "a\nb\n" : "");
  });
}
