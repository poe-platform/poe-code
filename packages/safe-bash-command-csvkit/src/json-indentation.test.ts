import assert from "node:assert/strict";
import { test, vi } from "vitest";
import { defaultLimits, execute, type InvocationContext } from "./engine.js";
import { OwnedArguments } from "./argv.js";
import { utf8Codec } from "./codecs/utf8.js";
import { csvjson } from "./commands/csvjson.js";
import { Runtime } from "./runtime.js";
import { emit } from "./operations/json-table.js";

function fixture(input = "n\n2\n", overrides: Partial<InvocationContext> = {}) {
  const output: string[] = [];
  const cleanups: (() => Promise<void>)[] = [];
  const context: InvocationContext = {
    cwd: "/", env: {}, limits: defaultLimits, signal: new AbortController().signal,
    fs: { async readFile() { throw new Error("unexpected read"); }, async writeFile() { throw new Error("unexpected write"); } },
    stdin: (async function* () { yield new TextEncoder().encode(input); })(), stdinIsDefault: false,
    stdout: { async write(bytes) { output.push(new TextDecoder().decode(bytes)); } },
    stderr: { async write() {} },
    terminal: { stdinIsTTY: false, stdoutIsTTY: false, stderrIsTTY: false, columns: 80, lines: 24 },
    codecs: [utf8Codec], compression: [], databases: [],
    locale: { profile: "C", timezone: "UTC", formatNumber: String },
    clock: { now: () => 0 }, registerCleanup(cleanup) { cleanups.push(cleanup); }, ...overrides
  };
  return { context, output, async close() { await Promise.all(cleanups.map(cleanup => cleanup())); } };
}

for (const finite of [false, true]) {
  for (const command of ["csvjson", "csvstat"] as const) {
    test(`${command} refuses indentation before repeat with ${finite ? "finite" : "unlimited"} work and storage`, async () => {
      const f = fixture(undefined, { limits: { ...defaultLimits, maxOutputBytes: 64,
        ...(finite ? { maxWork: 100000, maxRetainedBytes: 100000 } : {}) } });
      const argv = ["-y0", ...(command === "csvstat" ? ["--json", "-i128"] : ["-i40"])];
      const repeat = vi.spyOn(String.prototype, "repeat");
      try {
        const status = await execute(command, { ...f.context, argv: new OwnedArguments(argv.map(value => new TextEncoder().encode(value)), defaultLimits) });
        const counts = repeat.mock.calls.map(([count]) => count);
        assert.equal(status, 78);
        assert.equal(f.output.join(""), command === "csvstat" ? "[" : "[\n" + " ".repeat(40) + "{");
        assert.equal(counts.includes(command === "csvstat" ? 128 : 80), false);
      } finally { repeat.mockRestore(); await f.close(); }
    });
  }
}

for (const [limits, message] of [
  [{ maxOutputBytes: 4 }, "output byte budget"],
  [{ maxWork: 6 }, "work budget"],
  [{ maxRetainedBytes: 39 }, "retained byte budget"]
] as const) {
  test(`JSON indentation admits ${message} before allocation`, async () => {
    const f = fixture(undefined, { limits: { ...defaultLimits, ...limits } });
    const runtime = new Runtime(f.context, csvjson, {});
    const repeat = vi.spyOn(String.prototype, "repeat");
    try {
      await assert.rejects(emit([null], runtime, 3), new RegExp(message));
      assert.equal(repeat.mock.calls.length, 0);
      assert.equal(f.output.join(""), "[");
    } finally { repeat.mockRestore(); await f.close(); }
  });
}

test("JSON indentation admits an exact-fit token and preserves it when the next token is refused", async () => {
  const f = fixture(undefined, { limits: { ...defaultLimits, maxOutputBytes: 5 } });
  const runtime = new Runtime(f.context, csvjson, {});
  try {
    await assert.rejects(emit([null], runtime, 3), /output byte budget/);
    assert.equal(f.output.join(""), "[\n   ");
  } finally { await f.close(); }
});

for (const [command, args, input] of [
  ["csvjson", [], "n\n2\n"],
  ["csvjson", ["--lat", "lat", "--lon", "lon"], "lat,lon,n\n1,2,3\n"],
  ["csvstat", ["--json"], "n\n2\n"]
] as const) {
  test(`${command} ${args.join(" ")} admits each nested padding against remaining output`, async () => {
    const f = fixture(input, { limits: { ...defaultLimits, maxOutputBytes: 97 } });
    const repeat = String.prototype.repeat;
    const refused: number[] = [];
    const spy = vi.spyOn(String.prototype, "repeat").mockImplementation(function (this: string, count: number) {
      if (this === " " && count + 1 > 97 - Buffer.byteLength(f.output.join(""))) refused.push(count);
      return repeat.call(this, count);
    });
    try {
      const argv = ["-y0", "-i10", ...args];
      assert.equal(await execute(command, { ...f.context, argv: new OwnedArguments(argv.map(value => new TextEncoder().encode(value)), defaultLimits) }), command === "csvjson" && args.length === 0 ? 0 : 78);
      assert.deepEqual(refused, []);
      assert.ok(f.output.join("").length > 0);
    } finally { spy.mockRestore(); await f.close(); }
  });
  test(`${command} ${args.join(" ")} preserves nested indent2 output at its exact byte limit`, async () => {
    let expected = "";
    for (const maxOutputBytes of [Infinity, -1]) {
      const f = fixture(input, { limits: { ...defaultLimits, maxOutputBytes: maxOutputBytes === -1 ? Buffer.byteLength(expected) : Infinity } });
      try {
        const argv = ["-y0", "-i2", ...args];
        assert.equal(await execute(command, { ...f.context, argv: new OwnedArguments(argv.map(value => new TextEncoder().encode(value)), defaultLimits) }), 0);
        const output = f.output.join("");
        assert.ok(JSON.parse(output));
        assert.ok(output.includes("\n  "));
        if (command === "csvjson" && args.length === 0) assert.equal(output, '[\n  {\n    "n": 2.0\n  }\n]');
        if (maxOutputBytes === Infinity) expected = output;
        else assert.equal(output, expected);
      } finally { await f.close(); }
    }
  });
}

test("JSON indentation waits for sink backpressure before allocating the next depth", async () => {
  let release!: () => void;
  const barrier = new Promise<void>(resolve => { release = resolve; });
  let entered!: () => void;
  const started = new Promise<void>(resolve => { entered = resolve; });
  const output: string[] = [];
  const f = fixture(undefined, { limits: { ...defaultLimits, maxOutputBytes: 100 }, stdout: { async write(bytes) {
    output.push(new TextDecoder().decode(bytes));
    if (output.length === 2) { entered(); await barrier; }
  } } });
  const repeat = vi.spyOn(String.prototype, "repeat");
  const runtime = new Runtime(f.context, csvjson, {});
  const operation = emit([[null]], runtime, 2);
  try {
    await started;
    assert.deepEqual(output, ["[", "\n  "]);
    assert.deepEqual(repeat.mock.calls, [[2]]);
    release();
    await operation;
    assert.equal(output.join(""), "[\n  [\n    null\n  ]\n]");
  } finally { release(); await operation; repeat.mockRestore(); await f.close(); }
});
