import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";
import { Budget, resolveJqLimits } from "../../../src/commands/structured/limits.js";
import { type JqLimits } from "../../../src/commands/structured/index.js";
import { runWithBytes, chunks, run } from "./helpers.js";
import { assertNative } from "../structured-stress/jq-grammar-native-v3.js";
import { Interpreter } from "../../../src/commands/structured/interpreter.js";
import { agentCommands, createMemoryFuseFileSystem, Shell, ShellLimitError } from "../../../src/index.js";

test("array assignment admits null padding before allocation or copying", async () => {
  const budget = new Budget(resolveJqLimits({ maxValueBytes: 16 }), new AbortController().signal);
  const interpreter = new Interpreter(budget, new Map());
  const input = [0];
  Object.defineProperty(input, Symbol.iterator, { value: () => assert.fail("copied before admission") });
  await assert.rejects(async () => interpreter.set(input, [500000], 1), /maxValueBytes/);
});

test("array assignment enforces the configured collection boundary", async () => {
  const interpreter = new Interpreter(new Budget(resolveJqLimits({ maxCollectionSize: 3 }), new AbortController().signal), new Map());
  await assert.rejects(async () => interpreter.set(null, [3], 1), /maxCollectionSize/);
  assert.deepEqual(await interpreter.set(null, [2], 1), [null, null, 1]);
});

test("array padding observes cancellation before completing a large fill", async () => {
  const controller = new AbortController();
  const interpreter = new Interpreter(new Budget(resolveJqLimits(), controller.signal), new Map());
  const reason = new Error("cancel padding");
  const timer = setTimeout(() => controller.abort(reason), 0);
  try { await assert.rejects(async () => interpreter.set(null, [500000], 1), error => error === reason); }
  finally { clearTimeout(timer); }
});

test("array padding preserves assignment and byte boundary semantics", async () => {
  for (const filter of [".[3]=1", ".[3]|=1", "setpath([3];1)"]) {
    const admitted = await run(["-nc", filter], "", { limits: { maxValueBytes: 18 } });
    assert.equal(admitted.stdout, "[null,null,null,1]\n", admitted.stderr);
    const refused = await run(["-nc", filter], "", { limits: { maxValueBytes: 17 } });
    assert.equal(refused.exitCode, 5);
    assert.match(refused.stderr, /maxValueBytes/);
  }
});

test("large array padding yields to a low shell CPU budget with bounded output", async () => {
  const shell = new Shell({ fs: (createMemoryFuseFileSystem()) }).use(agentCommands());
  try {
    await assert.rejects(shell.exec("jq -nc '.[500000]=1'", {
      limits: { maxCpuMs: 25, maxOutputBytes: 64 },
    }), error => error instanceof ShellLimitError && error.limit === "maxCpuMs");
  } finally { await shell.dispose(); }
});

test("compact JSON byte accounting is exact at container boundaries", async () => {
  for (const input of ["[0]", '{"a":0}', '"😀"', '["😀"]', "[]", "{}", '{"é":[0]}']) {
    const bytes = Buffer.byteLength(input);
    const result = await run(["-c", "."], chunks(input), { limits: { maxValueBytes: bytes } });
    assert.equal(result.stdout, `${input}\n`, result.stderr);
    assert.equal(result.exitCode, 0, input);
    assert.equal((await run(["-c", "."], input, { limits: { maxValueBytes: bytes - 1 } })).exitCode, 5);
    const budget = new Budget(resolveJqLimits({ maxValueBytes: bytes }), new AbortController().signal);
    assert.equal(budget.value(JSON.parse(input)), bytes);
  }
});

test("native JSON grammar, large decimals and division diagnostics", async () => {
  for (const input of ["NaN", "Infinity", "-Infinity", '"\\uD800"', '"\\uDC00"', '[}', '{"a":}', "01", "1.", "1e", "truefalse", '"bad\nstring"', "[1,]", '{"a":0,}', "\uFEFF0"]) {
    const result = await runWithBytes(["-c", "."], input);
    assertNative(result, ["-c", "."], input);
  }
  for (const bytes of [[255], [0xc3], [0xc3, 0x28], [0xed, 0xa0, 0x80]]) {
    const result = await runWithBytes(["-c", "."], Uint8Array.from(bytes));
    assertNative(result, ["-c", "."], Uint8Array.from(bytes));
  }
  for (const filter of ["1/0", "0/0", "1%0"]) {
    const result = await runWithBytes(["-nc", filter]);
    assertNative(result, ["-nc", filter], "null");
  }
  for (const input of ['1e9999', '[1e9999]', '{"a":1e9999}']) {
    const result = await runWithBytes(["-c", "."], input);
    assertNative(result, ["-c", "."], input);
  }
  for (const [filter, expected] of [["1e308*1e308", "1.7976931348623157e+308"], ['"1e9999"|tonumber', '1E+9999'], ['"[1e9999]"|fromjson', '[1E+9999]']]) {
    const result = await runWithBytes(["-nc", filter!]);
    assertNative(result, ["-nc", filter!], "null");
    assert.equal(result.stdout, `${expected}\n`);
  }
  const surrogate = await runWithBytes(["-c", "."], '"\\uD83D\\uDE00"');
  assertNative(surrogate, ["-c", "."], '"\\uD83D\\uDE00"');
});

test("streamed JSON parse diagnostics retain locations at every input split", async () => {
  for (const input of ['"\\uD800"', '[1,]', '{"a":}', '"bad\nstring"']) {
    const bytes = Buffer.from(input);
    for (let split = 1; split < bytes.length; split++) {
      let closed = false;
      const source = (async function* () {
        try { yield bytes.subarray(0, split); yield bytes.subarray(split); }
        finally { closed = true; }
      })();
      const result = await runWithBytes(["-c", "."], source);
      assertNative(result, ["-c", "."], input);
      assert.equal(closed, true);
    }
  }
});

test("depth limits cover inputs, constructed outputs, and source AST", async () => {
  for (const depth of [7, 8, 9]) {
    const source = "[".repeat(depth) + "0" + "]".repeat(depth);
    const result = await run(["-c", "."], source, { limits: { maxDepth: 8 } });
    assert.equal(result.exitCode, depth <= 8 ? 0 : 5, result.stderr);
  }
  const source = "[".repeat(9) + "0" + "]".repeat(9);
  assert.match((await run(["-nc", source], "", { limits: { maxDepth: 8 } })).stderr, /maxDepth/);
  for (const filter of ["(".repeat(1000) + "0" + ")".repeat(1000), Array(1000).fill(".").join("|"), ".a".repeat(1000)]) {
    const result = await run(["-nc", filter], "", { limits: { maxAstDepth: 64 } });
    assert.equal(result.exitCode, 5);
    assert.equal(result.stdout, "");
    assert.match(result.stderr, /maxAstDepth/);
    assert.doesNotMatch(result.stderr, /RangeError|call stack/);
  }
});

test("malformed recursive descent property syntax retains the current compile diagnostic", async () => {
  const result = await run(["-nc", "..a"]);
  assert.equal(result.exitCode, 3);
  assert.equal(result.stdout, "");
  assert.equal(result.stderr, "jq: error: syntax error, unexpected IDENT, expecting end of file (Unix shell quoting issues?) at <top-level>, line 1:\n..a  \njq: 1 compile error\n");
});

test("limits protect hidden Cartesian expansion, collections, and emitted results", async () => {
  const product = Array(12).fill("(0,1)").join("|");
  assert.equal((await run(["-nc", `[${product}]|length`])).stdout, "4096\n");
  const probes: [string, Partial<JqLimits>, string][] = [
    [`${product}|select(false)`, { maxSteps: 100 }, "maxSteps"],
    [`[${product}]`, { maxCollectionSize: 32 }, "maxCollectionSize"],
    [product, { maxResults: 8 }, "maxResults"],
    [".[1000]=0", { maxCollectionSize: 32 }, "maxCollectionSize"],
    ['("x"*1000000)?', { maxValueBytes: 64 }, "maxValueBytes"],
    ['[range(1000)|"x"*32]', { maxValueBytes: 128 }, "maxValueBytes"],
    ['[range(100)]|map("x"*32)', { maxValueBytes: 512 }, "maxValueBytes"],
    ['[range(100)]|sort_by("x"*32)', { maxValueBytes: 512 }, "maxValueBytes"],
  ];
  for (const [filter, limits, error] of probes) {
    const result = await run(["-nc", filter], "", { limits });
    assert.equal(result.exitCode, 5, filter); assert.match(result.stderr, new RegExp(error));
  }
});

test("input, source, output, slurp and result budgets enforce boundary values", async () => {
  assert.equal((await run(["."], "0 ", { limits: { maxInputBytes: 2 } })).stdout, "0\n");
  assert.match((await run(["."], "0  ", { limits: { maxInputBytes: 2 } })).stderr, /maxInputBytes/);
  assert.equal((await run(["-nc", "1+1"], "", { limits: { maxSourceBytes: 3 } })).stdout, "2\n");
  assert.match((await run(["-nc", "1+1"], "", { limits: { maxSourceBytes: 2 } })).stderr, /maxSourceBytes/);
  assert.equal((await run(["-nc", "0"], "", { limits: { maxOutputBytes: 2 } })).stdout, "0\n");
  assert.match((await run(["-nc", "0"], "", { limits: { maxOutputBytes: 1 } })).stderr, /maxOutputBytes/);
  const limited = await run(["-nc", "0,1"], "", { limits: { maxOutputBytes: 2 } });
  assert.equal(limited.stdout, "0\n"); assert.match(limited.stderr, /maxOutputBytes/);
  assert.equal((await run(["-sc", "."], "0 1", { limits: { maxValueBytes: 5 } })).stdout, "[0,1]\n");
  assert.match((await run(["-sc", "."], "0 1", { limits: { maxValueBytes: 4 } })).stderr, /maxValueBytes/);
  assert.match((await run(["-nc", "0,1"], "", { limits: { maxResults: 1 } })).stderr, /maxResults/);
});

test("hazardous expansion cases have a one-second killable outer deadline", async () => {
  const prepared = await build({
    entryPoints: [fileURLToPath(new URL("./hazard-worker.ts", import.meta.url))],
    bundle: true, packages: "external", platform: "node", format: "esm", target: "es2022", write: false,
    alias: {
      "safe-bash-contracts": fileURLToPath(new URL("../../../../safe-bash-contracts/dist", import.meta.url)),
      "@poe-code/safe-fs": fileURLToPath(new URL("../../../../safe-fs/src", import.meta.url)),
    },
  });
  for (const scenario of ["source", "json", "expansion", "allocation", "cancel"]) {
    const result = spawnSync(process.execPath, ["--input-type=module", "-", scenario], { input: prepared.outputFiles[0]!.text, encoding: "utf8", timeout: 1000, maxBuffer: 4096 });
    if (result.error) throw new Error(`${scenario}: hazard worker failed`, { cause: result.error });
    assert.equal(result.status, 0, `${scenario}: ${result.stderr}`); assert.equal(result.stdout.trim(), "ok");
  }
});

test("jq input modes retain byte, depth, work and result budgets", async () => {
  for (const mode of ["--stream", "--stream-errors", "--seq"]) {
    const input = mode === "--seq" ? '\x1e[[1]]\n' : '[[1]]\n';
    for (const limits of [{ maxInputBytes: 2 }, { maxDepth: 1 }, { maxSteps: 2 }, { maxOutputBytes: 1 }]) {
      const result = await run([mode, "-c", "."], input, { limits });
      assert.equal(result.exitCode, 5);
      assert.ok(result.stderr.includes(`${Object.keys(limits)[0]} limit exceeded`), result.stderr);
    }
  }
  assert.equal((await run(["--seq", "-c", "."], '\x1e0\n', { limits: { maxOutputBytes: 3 } })).stdout, '\x1e0\n');
  assert.ok((await run(["--stream-errors", "-c", "."], '[1,2]', { limits: { maxResults: 1 } })).stderr.includes("maxResults limit exceeded"));
  assert.ok((await run(["--stream-errors", "-c", "."], '["long"]', { limits: { maxValueBytes: 4 } })).stderr.includes("maxValueBytes limit exceeded"));
});
