import assert from "node:assert/strict";
import test from "node:test";
import { setImmediate } from "node:timers/promises";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { readFuseFile } from "@poe-code/safe-fs/runtime-core";
import { toByteSource, type CommandContext } from "safe-bash-contracts";
import { createBoundedRegexProvider } from "safe-bash-regex-engine/execution/bounded-provider";
import { RegexExecutor, withRegexSession } from "safe-bash-regex-engine/execution/portable";
import { Budget, settings, type CsplitLimits } from "./internal.js";
import { Lifecycle, Lines, Outputs } from "./io.js";
import { parseOptions, suffixFormatter } from "./options.js";
import { Matcher, preparePatterns } from "./patterns.js";
import { Splitter } from "./split.js";

// Count backing stores, not just views or the command's own budget estimates.
function payload(input: Lines): number {
  const lines = Reflect.get(input, "lines") as Map<number, Uint8Array> | Uint8Array[];
  const parts = Reflect.get(input, "partial") as Uint8Array[];
  const stores = new Set([...lines.values(), ...parts].map(value => value.buffer));
  return [...stores].reduce((sum, buffer) => sum + buffer.byteLength, 0);
}

async function split(size: number, patterns: string[], limits: Partial<CsplitLimits> = {}, failure?: "abort" | "source" | "sink") {
  const fs = createMemoryFuseFileSystem();
  const controller = new AbortController();
  const reason = new Error("injected failure");
  let returned = false;
  let peak = 0;
  let samples = 0;
  const context: CommandContext = {
    command: "csplit", args: ["-", ...patterns], cwd: "/", env: {}, fs, signal: controller.signal,
    stdin: (async function* () {
      const chunk = Uint8Array.of(97, 10);
      try {
        for (let i = 1; i <= size; i++) {
          if (i === 5 && failure === "source") throw reason;
          chunk[0] = i % (size / 2) === 0 ? 98 : 97;
          chunk[1] = 10;
          yield chunk;
          chunk.fill(0); // The consumer must own bytes across producer reuse.
        }
      } finally { returned = true; }
    })(),
    stdout: { async write() {} }, stderr: { async write() {} },
  };
  const budget = new Budget(context, settings({ limits: { maxBufferedBytes: 70_000, ...limits } }));
  const lifecycle = new Lifecycle(budget);
  const input = new Lines(lifecycle);
  const observe = () => {
    const retained = payload(input);
    peak = Math.max(peak, retained);
    const buffers = Reflect.get(budget, "buffers") as Map<object, number>;
    assert.ok((buffers.get(input) ?? 0) >= retained, "live storage is charged to the buffer budget");
  };
  const release = input.release.bind(input);
  input.release = number => { release(number); observe(); };
  const options = parseOptions(context.args, budget);
  const output = new Outputs(lifecycle, options, suffixFormatter(options, budget), input);
  const write = output.write.bind(output);
  output.write = async value => {
    observe();
    samples++;
    await setImmediate(); // Backpressure while a line remains in use.
    if (samples === 4 && failure === "abort") controller.abort(reason);
    if (samples === 4 && failure === "sink") throw reason;
    await write(value);
  };
  const executor = new RegexExecutor(createBoundedRegexProvider());
  let error: unknown;
  try {
    await withRegexSession(context, executor, async session => {
      const matcher = new Matcher(session, budget);
      await new Splitter(input, output, matcher).run(await preparePatterns(options.operands.slice(1), matcher));
      output.succeeded = true;
      return { exitCode: 0 };
    });
  } catch (caught) { error = caught; }
  finally { await lifecycle.close(); await executor.dispose(); }
  assert.equal(returned, true);
  assert.equal(payload(input), 0);
  assert.equal((Reflect.get(budget, "buffers") as Map<object, number>).size, 0);
  return { fs, peak, samples, error, reason };
}

for (const kind of ["numeric", "regex", "negative", "repeated", "ignored", "suppressed"] as const) {
  test(`${kind} splits retain only active lines as input doubles`, async () => {
    for (const size of [8, 16, 32]) {
      const patterns = kind === "numeric" ? [String(size / 2)]
        : kind === "negative" ? ["/b/-2", "{1}"]
        : kind === "repeated" ? ["/b/", "{1}"]
        : kind === "ignored" ? ["%b%-2", "{1}"]
        : kind === "suppressed" ? ["--suppress-matched", "/b/", "{1}"] : ["/b/+1"];
      // Options are parsed separately from the split operands.
      const run = await split(size, patterns);
      assert.equal(run.error, undefined);
      assert.ok(run.peak <= 8, `${size} lines retained ${run.peak} bytes`);
      assert.ok(run.samples > 0);
      const source = "a\n".repeat(size / 2 - 1) + "b\n";
      const prefix = "a\n".repeat(size / 2 - 1);
      const expected = kind === "numeric" ? [prefix, "b\n" + source]
        : kind === "repeated" ? [prefix, "b\n" + prefix, "b\n"]
        : kind === "suppressed" ? [prefix, prefix, ""]
        : kind === "negative" ? ["a\n".repeat(size / 2 - 3), "a\na\nb\n" + "a\n".repeat(size / 2 - 3), "a\na\nb\n"]
        : kind === "ignored" ? ["a\na\nb\n"] : [source, source];
      for (const [index, content] of expected.entries()) {
        assert.equal(new TextDecoder().decode(await readFuseFile(run.fs, `/xx0${index}`)), content);
      }
      await assert.rejects(readFuseFile(run.fs, `/xx0${expected.length}`), { code: "ENOENT" });
    }
  });
}

test("a finite buffer budget allows a longer sequential stream", async () => {
  const run = await split(1024, ["512"]);
  assert.equal(run.error, undefined);
  assert.ok(run.peak <= 4);
});

for (const [limits, message] of [
  [{ maxInputBytes: 12 }, "input bytes limit exceeded"],
  [{ maxLines: 6 }, "line count limit exceeded"],
] as const) test(`${message} remains cumulative after consumption`, async () => {
  const run = await split(16, ["8"], limits);
  assert.equal((run.error as Error)?.message, message);
});

for (const failure of ["abort", "source", "sink"] as const) test(`${failure} releases retained input`, async () => {
  const run = await split(16, ["8"], {}, failure);
  assert.equal(run.error, run.reason);
  await assert.rejects(readFuseFile(run.fs, "/xx00"), { code: "ENOENT" });
});

for (const chunks of [["a\nb\nc"], ["a", "\nb", "\nc"], ["a\nb\n", "c"]]) {
  test(`releasing lines preserves fragmented and unterminated input: ${JSON.stringify(chunks)}`, async () => {
    const context: CommandContext = {
      command: "csplit", args: [], cwd: "/", env: {}, fs: createMemoryFuseFileSystem(),
      signal: new AbortController().signal,
      stdin: (async function* () { for (const chunk of chunks) yield* toByteSource(chunk); })(),
      stdout: { async write() {} }, stderr: { async write() {} },
    };
    const lifecycle = new Lifecycle(new Budget(context, settings({ limits: { maxBufferedBytes: 1024 } })));
    const input = new Lines(lifecycle);
    try {
      for (const [index, expected] of ["a\n", "b\n", "c"].entries()) {
        assert.equal(new TextDecoder().decode(await input.get(index + 1)), expected);
        input.release(index + 1);
      }
      assert.equal(await input.get(4), undefined);
      assert.equal(payload(input), 0);
    } finally { await lifecycle.close(); }
  });
}
