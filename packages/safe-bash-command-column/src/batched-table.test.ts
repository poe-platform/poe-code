import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { FsError, toByteSource, type CommandContext } from "safe-bash-contracts";
import { filesystemOutputBudgets } from "safe-bash-contracts/filesystem-output-budget";
import { createColumnCommand, type ColumnCommandsOptions } from "./index.js";
import fixtures from "./fixtures/formatted-tables.json" with { type: "json" };

async function run(args: readonly string[], input: string, options: ColumnCommandsOptions = {}, overrides: Partial<CommandContext> = {}) {
  const chunks: Uint8Array[] = [];
  let stderr = "";
  const context: CommandContext = {
    command: "column", args, cwd: "/", env: {}, fs: createMemoryFuseFileSystem(),
    signal: new AbortController().signal, stdin: toByteSource(input),
    stdout: { async write(bytes) { chunks.push(bytes); } },
    stderr: { async write(bytes) { stderr += Buffer.from(bytes).toString(); } },
    ...overrides,
  };
  const result = await createColumnCommand(options).execute(context);
  return { ...result, chunks, stdout: Buffer.concat(chunks).toString(), stderr };
}

// Recorded with util-linux column 2.39.3; tests never invoke the native tool.
// Unlimited width follows column(1): table cells are not shortened, and lists
// retain one input record per output line.
for (const width of ["0", "unlimited"]) {
  test(`unlimited width ${width} preserves table cells and list records`, async () => {
    for (const args of [["-c", width], [`--output-width=${width}`], [`--columns=${width}`]]) {
      for (const formatting of [[], ["-W", "1"], ["-T", "1"], ["-m"]]) {
        const result = await run(["-t", ...formatting, ...args], "abcdef x\n");
        assert.equal(result.exitCode, 0, result.stderr);
        assert.equal(result.stderr, "");
        assert.equal(result.stdout, "abcdef  x\n");
      }
      for (const fill of [[], ["-x"]]) {
        const result = await run([...fill, ...args], "one\ntwo\nthree\n");
        assert.equal(result.exitCode, 0, result.stderr);
        assert.equal(result.stderr, "");
        assert.equal(result.stdout, "one\ntwo\nthree\n");
      }
    }
  });

  test(`unlimited width ${width} retains explicit resource limits`, async () => {
    for (const limits of [{ maxWidth: 3 }, { maxOutputBytes: 3 }]) {
      const result = await run(["-t", "-W", "1", "-c", width], "abcdef x\n", { limits });
      assert.equal(result.exitCode, 1);
      assert.ok(result.stderr.includes("limit"), result.stderr);
      assert.ok(Buffer.byteLength(result.stdout) <= 3);
    }
  });
}

test("finite output width still truncates selected table cells", async () => {
  const result = await run(["-t", "-T", "1", "-c", "6"], "abcdef x\n");
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stderr, "");
  assert.equal(result.stdout, "abc  x\n");
});

for (const fixture of fixtures) {
  test(`formatted ${fixture.name} tables batch complete native output`, async () => {
    const headings = fixture.args.includes("-N");
    const end = fixture.stdout.indexOf("\n") + 1;
    const header = headings ? fixture.stdout.slice(0, end) : "";
    const body = headings ? fixture.stdout.slice(end) : fixture.stdout;
    for (const repeats of [10, 100]) {
      const result = await run(fixture.args, fixture.input.repeat(repeats));
      assert.equal(result.exitCode, 0, result.stderr);
      assert.equal(result.stdout, header + body.repeat(repeats));
      assert.ok(result.chunks.every(chunk => chunk.length <= 8192));
      assert.ok(result.chunks.length <= 20 + Math.ceil(Buffer.byteLength(result.stdout) / 8192), `${result.chunks.length} writes`);
    }
  });
}

for (const [limit, expected] of [[0, ""], [3, "x  "], [6, "x  100"], [7, "x  100\n"], [8, "x  100\ny"], [10, "x  100\ny  "], [14, "x  100\ny  200\n"]] as const) {
  test(`finite shell quota ${limit} retains its admitted formatted prefix`, async () => {
    let output = "";
    const registerCleanup = () => {};
    const shellBudget = {
      sinkBudget: (sink: CommandContext["stdout"]) => sink,
      remainingBytes: () => limit - Buffer.byteLength(output),
    };
    filesystemOutputBudgets.set(registerCleanup, shellBudget);
    const result = await run(["-t", "-R", "1"], "x 100\ny 200\n", {}, {
      registerCleanup,
      stdout: { async write(bytes) {
        if (bytes.length > shellBudget.remainingBytes()) throw new FsError("EFBIG", { message: "shell output limit" });
        output += Buffer.from(bytes).toString();
      } },
    });
    assert.equal(output, expected);
    assert.equal(result.exitCode, limit === 14 ? 0 : 1);
    assert.equal(result.stderr, limit === 14 ? "" : "column: EFBIG: shell output limit\n");
  });
}

test("unlimited shell admission permits formatted batching", async () => {
  const registerCleanup = () => {};
  const shellBudget = { sinkBudget: (sink: CommandContext["stdout"]) => sink, remainingBytes: () => Infinity };
  filesystemOutputBudgets.set(registerCleanup, shellBudget);
  const fixture = fixtures[0]!;
  const result = await run(fixture.args, fixture.input.repeat(10), {}, { registerCleanup });
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stdout, fixture.stdout.repeat(10));
  assert.ok(result.chunks.length < 10, `${result.chunks.length} writes`);
});

for (const limit of ["shell bytes", "command bytes", "command work", "all"] as const) {
  test(`ample finite ${limit} permits bounded batching for 100 and 1,000 rows`, async () => {
    const fixture = fixtures[0]!;
    for (const repeats of [10, 100]) {
      let remaining = limit === "shell bytes" || limit === "all" ? 1_000_000 : Infinity;
      const chunks: Uint8Array[] = [];
      const registerCleanup = () => {};
      const shellBudget = { sinkBudget: (sink: CommandContext["stdout"]) => sink, remainingBytes: () => remaining };
      filesystemOutputBudgets.set(registerCleanup, shellBudget);
      const result = await run(fixture.args, fixture.input.repeat(repeats), { limits: {
        maxOutputBytes: limit === "command bytes" || limit === "all" ? 1_000_000 : Infinity,
        maxSteps: limit === "command work" || limit === "all" ? 1_000_000 : Infinity,
      } }, { registerCleanup, stdout: { async write(bytes) {
        assert.ok(bytes.length <= remaining);
        remaining -= bytes.length;
        chunks.push(bytes);
      } } });
      assert.equal(result.exitCode, 0, result.stderr);
      assert.equal(Buffer.concat(chunks).toString(), fixture.stdout.repeat(repeats));
      assert.ok(chunks.every(chunk => chunk.length <= 8192));
      assert.ok(chunks.length <= 6 + Math.ceil(Buffer.byteLength(fixture.stdout.repeat(repeats)) / 8192), `${chunks.length} writes`);
    }
  });
}

test("finite batching preserves fragment admission and error precedence at every small limit", async () => {
  const input = "x 100\ny 200\nz 300\n";
  const args = ["-t", "-R", "1"];
  for (const limits of [
    ...Array.from({ length: 22 }, (_, index) => ({ maxOutputBytes: index + 1 })),
    ...Array.from({ length: 40 }, (_, index) => ({ maxSteps: index + 65 })),
    ...Array.from({ length: 40 }, (_, index) => ({ maxSteps: index + 65, maxOutputBytes: 15 })),
  ]) {
    const registerCleanup = () => {};
    // Unknown allowance keeps the original fragment-at-a-time path as a control.
    filesystemOutputBudgets.set(registerCleanup, { sinkBudget: sink => sink });
    const control = await run(args, input, { limits }, { registerCleanup });
    const batched = await run(args, input, { limits });
    assert.deepEqual([batched.exitCode, batched.stdout, batched.stderr], [control.exitCode, control.stdout, control.stderr], JSON.stringify(limits));
  }
});

function deferred() {
  let resolve!: () => void;
  let reject!: (reason: unknown) => void;
  const promise = new Promise<void>((success, failure) => { resolve = success; reject = failure; });
  return { promise, resolve, reject };
}

test("formatted batches own bounded bytes and wait for the sink", async () => {
  const entered = deferred(), release = deferred();
  const fixture = fixtures.find(value => value.name === "unicode")!;
  const chunks: Uint8Array[] = [];
  let active = 0, paused = false;
  const pending = run(fixture.args, fixture.input.repeat(1000), { limits: { maxOutputBytes: 1_000_000, maxSteps: 1_000_000 } }, { stdout: { async write(bytes) {
    assert.equal(++active, 1);
    assert.ok(bytes.length <= 8192);
    chunks.push(bytes);
    if (!paused && bytes.length > 8000) { paused = true; entered.resolve(); await release.promise; }
    active--;
  } } });
  await entered.promise;
  const count = chunks.length, saved = chunks.map(chunk => Buffer.from(chunk));
  await new Promise<void>(resolve => setImmediate(resolve));
  assert.equal(chunks.length, count);
  release.resolve();
  assert.equal((await pending).exitCode, 0);
  assert.equal(Buffer.concat(chunks).toString(), fixture.stdout.repeat(1000));
  assert.deepEqual(chunks.slice(0, count).map(chunk => Buffer.from(chunk)), saved);
});

test("formatted batch cancellation retains the reason and observes a late sink rejection", async () => {
  const controller = new AbortController(), reason = new FsError("ENOENT", { message: "batch cancelled" });
  const entered = deferred(), release = deferred();
  const fixture = fixtures[0]!, chunks: Uint8Array[] = [];
  const pending = run(fixture.args, fixture.input.repeat(1000), { limits: { maxOutputBytes: 1_000_000, maxSteps: 1_000_000 } }, { signal: controller.signal, stdout: { async write(bytes) {
    chunks.push(bytes);
    if (bytes.length > 8000) { entered.resolve(); await release.promise; }
  } } });
  const rejected = assert.rejects(pending, error => error === reason);
  await entered.promise;
  const count = chunks.length;
  controller.abort(reason);
  await rejected;
  release.reject(new Error("late sink rejection"));
  await new Promise<void>(resolve => setImmediate(resolve));
  assert.equal(chunks.length, count);
  const output = Buffer.concat(chunks);
  assert.deepEqual(output, Buffer.from(fixture.stdout.repeat(1000)).subarray(0, output.length));
});

test("formatted batch sink failure stops output without retrying the failed batch", async () => {
  const fixture = fixtures[0]!, chunks: Uint8Array[] = [];
  let failed = false;
  const result = await run(fixture.args, fixture.input.repeat(1000), { limits: { maxOutputBytes: 1_000_000, maxSteps: 1_000_000 } }, { stdout: { async write(bytes) {
    assert.equal(failed, false, "no output after sink failure");
    if (bytes.length > 8000) { failed = true; throw new FsError("EPIPE", { message: "batch sink closed" }); }
    chunks.push(bytes);
  } } });
  assert.equal(result.exitCode, 1);
  assert.match(result.stderr, /batch sink closed/);
  assert.equal(Buffer.concat(chunks).toString(), fixture.stdout.slice(0, fixture.stdout.indexOf("\n") + 1));
});

test("large formatted padding and separators remain bounded after the first row", async () => {
  const wide = "b".repeat(30_000);
  const result = await run(["-t", "-s:", "-R", "1"], `a:${wide}:c\nd:x:e\n`);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stdout, `a  ${wide}  c\nd  x${" ".repeat(30_001)}e\n`);
  assert.ok(result.chunks.every(chunk => chunk.length <= 8192));
  const separator = "界".repeat(4000);
  const separated = await run(["-t", "-R", "1", "-o", separator], "a b\nc d\ne f\n");
  assert.equal(separated.exitCode, 0, separated.stderr);
  assert.equal(separated.stdout, `a${separator}b\nc${separator}d\ne${separator}f\n`);
  assert.ok(separated.chunks.every(chunk => chunk.length <= 8192));
});

test("finite command output budgets preserve partial second-row fragments", async () => {
  for (const [limit, prefix] of [[8, "x  100\ny"], [10, "x  100\ny  "]] as const) {
    const result = await run(["-t", "-R", "1"], "x 100\ny 200\n", { limits: { maxOutputBytes: limit } });
    assert.equal(result.exitCode, 1);
    assert.equal(result.stdout, prefix);
    assert.match(result.stderr, /output limit/);
  }
});

test("unknown shell admission retains fragment boundaries", async () => {
  const registerCleanup = () => {};
  filesystemOutputBudgets.set(registerCleanup, { sinkBudget: sink => sink });
  const result = await run(["-t", "-R", "1"], "x 100\ny 200\n", {}, { registerCleanup });
  assert.equal(result.exitCode, 0, result.stderr);
  assert.deepEqual(result.chunks.map(chunk => Buffer.from(chunk).toString()), ["x", "  ", "100", "\n", "y", "  ", "200", "\n"]);
});

test("finite work budgets retain the prefix and win before later output", async () => {
  for (const [maxSteps, prefix, exitCode] of [[50, "", 1], [60, "x  100", 1], [70, "x  100\ny  200\n", 0]] as const) {
    const result = await run(["-t", "-R", "1"], "x 100\ny 200\n", { limits: { maxSteps } });
    assert.equal(result.exitCode, exitCode);
    assert.equal(result.stdout, prefix);
    if (exitCode) assert.match(result.stderr, /work limit/);
    else assert.equal(result.stderr, "");
  }
});

test("early consumers stop at the first formatted fragment", async () => {
  let writes = 0;
  const result = await run(["-t", "-R", "1"], "x 100\ny 200\n", {}, { stdout: { async write(bytes) {
    assert.equal(++writes, 1);
    assert.equal(Buffer.from(bytes).toString(), "x");
    throw new FsError("EPIPE", { message: "consumer closed" });
  } } });
  assert.equal(result.exitCode, 1);
  assert.equal(writes, 1);
  assert.match(result.stderr, /consumer closed/);
});
