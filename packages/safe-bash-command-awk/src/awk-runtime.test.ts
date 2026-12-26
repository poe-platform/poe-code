import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { createCommandArguments, toByteSource, type CommandContext } from "safe-bash-contracts";
import { Budget } from "safe-bash-io-engine/commands/text-programs/shared";
import { Reader } from "./awk-reader.js";
import { AwkRuntime } from "./awk-runtime.js";
import { AwkParser, builtinArities } from "./awk-syntax.js";
import { AwkRetention } from "./awk-retention.js";

test("print preserves exact digits of large integral doubles", async () => {
  const run = await runtime("BEGIN { print 2 ^ 63, 2 ^ 64; print -(2 ^ 63), -(2 ^ 64) }");
  assert.equal(await run.instance.runSyncOrAsync(), 0);
  assert.equal(run.stdout(), "9223372036854775808 18446744073709551616\n-9223372036854775808 -18446744073709551616\n");
});

for (const argument of ["", '""', '"/dev/stdout"']) {
  test(`fflush(${argument}) publishes buffered output before the next statement`, async () => {
    const writes: string[] = [];
    const run = await runtime(`BEGIN { printf "ready"; result = fflush(${argument}); print result > "/dev/stdout" }`, output => writes.push(output));
    assert.equal(await run.instance.runSyncOrAsync(), 0);
    assert.deepEqual(writes, ["ready", "0\n"]);
  });
}

for (const program of ['{ print $0 }', 'BEGIN { print "ready" } { print $0 }', 'BEGIN { while (getline > 0) print $0 }', 'BEGIN { while ((getline line < "/input") > 0) print line }']) {
  test(`flush stdout before requesting upstream input: ${program}`, async () => {
    const run = await runtime(program);
    const encoder = new TextEncoder();
    const iterator = (async function* () {
      if (program.includes('print "ready"')) assert.equal(run.stdout(), "ready\n");
      yield encoder.encode("first\n");
      assert.equal(run.stdout(), program.includes('print "ready"') ? "ready\nfirst\n" : "first\n");
      yield encoder.encode("second\n");
    })()[Symbol.asyncIterator]();
    run.context.fs.read = async () => { const next = await iterator.next(); return next.done ? new Uint8Array() : next.value; };
    assert.equal(await run.instance.runSyncOrAsync(), 0);
    assert.equal(run.stdout(), program.includes('print "ready"') ? "ready\nfirst\nsecond\n" : "first\nsecond\n");
  });
}

test("fflush preserves named output handles and reports unknown outputs", async () => {
  const run = await runtime('BEGIN { print "first" > "/result"; print fflush("/result"); print "second" > "/result"; print fflush("/unknown"); print fflush("/input"); print fflush("/dev/stderr") }');
  assert.equal(await run.instance.runSyncOrAsync(), 0);
  assert.equal(run.stdout(), "0\n-1\n-1\n0\n");
  assert.equal(new TextDecoder().decode(await readFuseFile(run.fs, "/result")), "first\nsecond\n");
});

test("fflush evaluates its filename exactly once and handles an empty buffer", async () => {
  const run = await runtime('BEGIN { print fflush(); names[1]="/dev/stdout"; printf "ready"; print fflush(names[++i]); print i }');
  assert.equal(await run.instance.runSyncOrAsync(), 0);
  assert.equal(run.stdout(), "0\nready0\n1\n");
  assert.throws(() => new AwkParser('BEGIN { fflush("a", "b") }', builtinArities).parse());
});

test("input-boundary flushing honors stdout backpressure before requesting input", async () => {
  const run = await runtime('BEGIN { print "ready" } { print $0 }');
  let started!: () => void;
  let drained!: () => void;
  const writing = new Promise<void>(resolve => { started = resolve; });
  const drain = new Promise<void>(resolve => { drained = resolve; });
  let requested = false;
  run.context.stdout.write = async () => { started(); await drain; };
  const iterator = (async function* () {
    requested = true;
    yield new TextEncoder().encode("first\n");
  })()[Symbol.asyncIterator]();
  run.context.fs.read = async () => { const next = await iterator.next(); return next.done ? new Uint8Array() : next.value; };
  const execution = run.instance.runSyncOrAsync();
  await writing;
  assert.equal(requested, false);
  drained();
  assert.equal(await execution, 0);
  assert.equal(requested, true);
});

for (const program of ['BEGIN { print "ready"; fflush() }', 'BEGIN { print "ready" } { print $0 }']) {
  test(`stdout failure stops execution before upstream reads: ${program}`, async () => {
    const run = await runtime(program);
    const failure = new Error("stdout failed");
    let requested = false;
    run.context.stdout.write = async () => { throw failure; };
    const iterator = (async function* () {
      requested = true;
      yield new TextEncoder().encode("first\n");
    })()[Symbol.asyncIterator]();
    run.context.fs.read = async () => { const next = await iterator.next(); return next.done ? new Uint8Array() : next.value; };
    await assert.rejects(async () => await run.instance.runSyncOrAsync(), error => error === failure);
    assert.equal(requested, false);
  });
}

async function runtime(source: string, onOutput?: (text: string, retained: number) => void) {
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/input", new TextEncoder().encode("first\nsecond\n"));
  const retention = new AwkRetention(4096);
  let stdout = "";
  const argumentValues = createCommandArguments([]);
  const context: CommandContext = {
    command: "awk", args: [], argumentValues, cwd: "/", env: {}, fs: fs, stdin: toByteSource(""),
    stdout: { async write(bytes) {
      const output = new TextDecoder().decode(bytes);
      stdout += output;
      onOutput?.(output, retention.retainedBytes);
    } },
    stderr: { async write() {} }, signal: new AbortController().signal,
  };
  const budget = new Budget(context, {});
  // Keep the initial execution synchronous; explicit redirected writes suspend it.
  budget.checkpointSync = () => undefined;
  const instance = new AwkRuntime(new AwkParser(source, builtinArities).parse(), context, budget, retention, ["/input"], []);
  return { instance, budget, context, retention, fs, stdout: () => stdout };
}

for (const [args, expected] of [
  ['(OFS=":"), "b"', "::b\n"],
  ['"a", (ORS="!\\n")', "a !\n!\n"],
  ['(OFMT="%.2f"), 1/3', "%.2f 0.33\n"],
  ['1/3, (OFMT="%.2f"), 1/3', "0.333333 %.2f 0.33\n"],
]) test(`synchronous print evaluation: ${args}`, async () => {
  const run = await runtime(`{ print ${args}; exit }`);
  assert.equal(await run.instance.runSyncOrAsync(), 0);
  assert.equal(run.stdout(), expected);
});

for (const rules of [
  '{ print "suspend" > "/dev/stdout"; exit }',
  '{ print "suspend" > "/dev/stdout" } { exit }',
]) test(`release input before END after asynchronous rule: ${rules}`, async t => {
  let checked = false, closed = false;
  const close = Reader.prototype.close;
  t.mock.method(Reader.prototype, "close", function (this: Reader) {
    closed = true;
    return close.call(this);
  });
  const run = await runtime(`${rules} END { print "end" > "/dev/stdout" }`, (output) => {
    if (output.includes("end\n")) { checked = true; assert.equal(closed, true); }
  });
  assert.equal(await run.instance.runSyncOrAsync(), 0);
  assert.equal(checked, true);
});

test("END getline keeps the main input alive after asynchronous exit", async () => {
  const run = await runtime('{ print "suspend" > "/dev/stdout"; exit } END { getline; print $0 }');
  assert.equal(await run.instance.runSyncOrAsync(), 0);
  assert.equal(run.stdout(), "suspend\nsecond\n");
});

for (const args of ['f(), 1/3', '1/3, f(), 1/3']) test(`print resumes argument formatting after suspension: ${args}`, async () => {
  const run = await runtime(`function f() { print "pause" > "/dev/stdout"; OFS=":"; ORS="!"; OFMT="%.2f"; return 1/3 } { print ${args}; exit }`);
  assert.equal(await run.instance.runSyncOrAsync(), 0);
  assert.equal(run.stdout(), args.startsWith('f') ? "pause\n0.33:0.33!" : "pause\n0.333333:0.33:0.33!");
});

test("aborted awk releases the budget context before propagating cancellation", async () => {
  const controller = new AbortController();
  const run = await runtime('{ print $0 > "/dev/stdout" }', () => controller.abort(new Error("cancelled")));
  run.context.env.SECRET_KEY = "tenant-secret";
  Object.assign(run.context, { signal: controller.signal });
  await assert.rejects(async () => await run.instance.runSyncOrAsync(), /cancelled/);
  const retained = run.budget as unknown as { context: CommandContext; signal: AbortSignal };
  assert.notEqual(retained.context, run.context);
  assert.equal(retained.signal.aborted, false);
});

for (const [args, expected] of [
  ['++x, -1', '1 -1'],
  ['++x, 1.5', '1 1.5'],
  ['++x, "' + 'a'.repeat(241) + '"', '1 ' + 'a'.repeat(241)],
  ['++x, (x += 10), -1', '1 11 -1'],
  ['++x, sub(/first/, "changed"), -1', '1 1 -1'],
] as const) test(`print evaluates side effects once: ${args}`, async () => {
  const run = await runtime(`{ print ${args}; print x; exit }`);
  assert.equal(await run.instance.runSyncOrAsync(), 0);
  assert.equal(run.stdout(), `${expected}\n${args.includes('x +=') ? 11 : 1}\n`);
});

for (const statement of [
  'print ++x, (getline line < "/input"), line',
  'printf "%d %d:%s\\n", ++x, (getline line < "/input"), line',
]) test(`output resumes getline without repeating arguments: ${statement}`, async () => {
  const run = await runtime(`{ ${statement}; print x; exit }`);
  assert.equal(await run.instance.runSyncOrAsync(), 0);
  assert.equal(run.stdout(), statement.startsWith('printf') ? '1 1:first\n1\n' : '1 1 first\n1\n');
});

for (const program of [
  '{ print $1 }',
  '{ sum[$1]++; } END { print sum["first"] }',
  'END { print ENVIRON["TENANT"] }',
  'BEGIN { FS=":"; OFS="::"; ORS="!"; RS="\\n"; SUBSEP="key"; OFMT="%.2f"; CONVFMT="%.3f" } { print $1 }',
]) test(`awk releases the entire retention ledger after ${program}`, async () => {
  for (let invocation = 0; invocation < 3; invocation++) {
    const run = await runtime(program);
    run.context.env.TENANT = `tenant-${invocation}`;
    assert.equal(await run.instance.runSyncOrAsync(), 0);
    assert.equal(run.retention.retainedBytes, 0);
  }
});

for (const initial of [0, 5000]) {
  for (const [statement, expected] of [
    ['print "add:", (x + (++x))', `add: ${2 * initial + 3}\n`],
    ['print "sub:", (x - (x += 10))', 'sub: -10\n'],
    ['print "print:", x, ++x', `print: ${initial + 1} ${initial + 2}\n`],
    ['printf "printf: %d %d\\n", x, ++x', `printf: ${initial + 1} ${initial + 2}\n`],
  ]) test(`numeric updates preserve earlier operands: ${initial}; ${statement}`, async () => {
    const run = await runtime(`BEGIN { x = ${initial}; x++; ${statement} }`);
    assert.equal(await run.instance.runSyncOrAsync(), 0);
    assert.equal(run.stdout(), expected);
  });
}

for (const [update, next] of [
  ['++x', 5002], ['--x', 5000], ['x++', 5001], ['x--', 5001],
  ['x += 10', 5011], ['x -= 10', 4991], ['x *= 2', 10002],
  ['x /= 3', 1667], ['x %= 10', 1], ['x ^= 2', 25010001],
] as const) test(`numeric update preserves aliases and operands: ${update}`, async () => {
  const run = await runtime(`BEGIN { x = 5000; x++; saved = x; printf "%d %d %d\\n", x, (${update}), saved }`);
  assert.equal(await run.instance.runSyncOrAsync(), 0);
  assert.equal(run.stdout(), `5001 ${next} 5001\n`);
});

for (const [expression, expected] of [
  ["-1", "-1"],
  ["1.5", "1.5"],
  ['"' + "a".repeat(300) + '"', "a".repeat(300)],
  ['tolower("ABC")', "abc"],
]) test(`record print evaluates arguments once around ${expression}`, async () => {
  const run = await runtime(`{ x = 0; print ++x, ${expression}, ++x; print x }`);
  assert.equal(await run.instance.runSyncOrAsync(), 0);
  assert.equal(run.stdout(), `1 ${expected} 2\n2\n`.repeat(2));
});

for (const format of ['"%d %s %d\\n"', 'tolower("%d %s %d\\n")']) {
  test(`record printf evaluates arguments once with format ${format}`, async () => {
    const run = await runtime(`{ x = 0; printf ${format}, ++x, tolower("ABC"), ++x; print x }`);
    assert.equal(await run.instance.runSyncOrAsync(), 0);
    assert.equal(run.stdout(), "1 abc 2\n2\n".repeat(2));
  });
}

for (const statement of [
  'print ++x, fact(5), gcd(5, 12), ++x',
  'printf "%d %d %d %d\\n", ++x, fact(5), gcd(5, 12), ++x',
]) test(`record output preserves recursive call frames: ${statement}`, async () => {
  const run = await runtime(`
    function fact(n) { calls++; return n <= 1 ? 1 : n * fact(n - 1) }
    function gcd(a, b, t) { calls++; while (b != 0) { t = b; b = a % b; a = t } return a }
    { x = 0; calls = 0; ${statement}; print x, calls }
  `);
  assert.equal(await run.instance.runSyncOrAsync(), 0);
  assert.equal(run.stdout(), "1 120 1 2\n2 6\n".repeat(2));
});

for (const builtin of ["sub", "gsub"]) {
  test(`${builtin} preserves replacement backslashes`, async () => {
    const run = await runtime(String.raw`BEGIN { t = "a b"; ${builtin}(" ", "\\\\", t); print t }`);
    assert.equal(await run.instance.runSyncOrAsync(), 0);
    assert.equal(run.stdout(), "a\\\\b\n");
  });
}

for (const source of [
  'BEGIN { a[1][2]="retained nested text"; delete a[1]; print length(a) }',
  'function f(x) { x[1][2]="retained nested text" } BEGIN { f(a); delete a; print length(a) }',
  'BEGIN { a[1][2]="retained nested text"; asort(a,b); delete a; print length(b) }',
  'function cmp(i1,v1,i2,v2) { return v1[1]-v2[1] } BEGIN { a[1][1]=2; a[2][1]=1; asort(a,a,"cmp"); delete a }',
  'BEGIN { a[1]="retained text"; a[2]="more retained text"; PROCINFO["sorted_in"]="@val_str_asc"; for (i in a) break }',
]) test(`nested array cleanup releases retained text: ${source}`, async () => {
  const run = await runtime(source);
  assert.equal(await run.instance.runSyncOrAsync(), 0);
  assert.equal(run.retention.retainedBytes, 0);
});

test("sort key snapshots enforce and release retained text on failure", async () => {
  const run = await runtime('BEGIN { a[sprintf("%02000d",1)]=1; a[sprintf("%02000d",2)]=2; asorti(a,b,"@ind_str_asc") }');
  await assert.rejects(async () => await run.instance.runSyncOrAsync(), /retained text limit/);
  assert.equal(run.retention.retainedBytes, 0);
});

test("asort nested copies enforce and release retained text on failure", async () => {
  const run = await runtime('BEGIN { a["x"][1][2]=sprintf("%03000d",1); asort(a,b) }');
  await assert.rejects(async () => await run.instance.runSyncOrAsync(), /retained text limit/);
  assert.equal(run.retention.retainedBytes, 0);
});
