import { mkdirFusePath, symlinkFusePath, writeFuseFile } from "@poe-code/safe-fs/runtime-core";

import assert from "node:assert/strict";
import { test } from "node:test";
import { commandRuntimeIdentity, createCommandArguments, type ByteSource } from "../../../src/contracts/index.js";
import { shellValueFromBytes } from "../../../src/contracts/value.js";
import { registerYieldCheckpoint } from "../../../src/contracts/yield.js";
import { createYqCommand, createYqCommands, yqCommands } from "safe-bash-command-yq/query";
import { Budget, JqLimitError } from "../../../src/commands/structured/limits.js";
import { createMemoryFuseFileSystem } from "../../../src/fs/memory/index.js";
import { Shell } from "../../../src/shell/index.js";
import { run } from "./helpers.js";

const flowCases = [
  { input: "[\n  1, # comment\n  2\n]", value: [1, 2] },
  { input: "[\n  1, # [\n  2\n]", value: [1, 2] },
  { input: "[ # ] } '\" ignored\n  1,\n  # [ another\n  2 # final\n]", value: [1, 2] },
  { input: "{a: 1, # }\n b: [2, # [\n 3]}", value: { a: 1, b: [2, 3] } },
  { input: "[\"# quoted\", 'it''s # quoted', abc#plain]", value: ["# quoted", "it's # quoted", "abc#plain"] },
  { input: "[\"first\n# quoted continuation\", 2]", value: ["first # quoted continuation", 2] },
  { input: `[1, # ${"[".repeat(300)}\n 2]`, value: [1, 2] },
  { input: "[1,# comment\n2]", value: [1, 2] },
  { input: "[# comment\n1]", value: [1] },
  { input: '["a"# comment\n]', value: ["a"] },
] as const;

for (const [index, entry] of flowCases.entries()) test(`canonical flow comment case ${index + 1}`, async () => {
  assert.deepEqual(await run(["-o", "json", "-c", "."], entry.input), {
    status: 0, stdout: `${JSON.stringify(entry.value)}\n`, stderr: "",
  });
});

for (const input of ["[foo # comment\nbar]", "[foo\n# comment\nbar]"]) test(`comments terminate plain scalars: ${JSON.stringify(input)}`, async () => {
  const result = await run(["-o", "json", "-c", "."], input);
  assert.equal(result.status, 5);
  assert.equal(result.stdout, "");
  assert.match(result.stderr, /INPUT_YAML_SYNTAX/u);
});

test("symlink/.. traversal belongs to native VFS", async () => {
  const memory = createMemoryFuseFileSystem();
  await mkdirFusePath(memory, "/a", { recursive: true });
  await mkdirFusePath(memory, "/b/child", { recursive: true });
  await symlinkFusePath(memory, "/b/child", "/a/link");
  await writeFuseFile(memory, "/a/data.yaml", Buffer.from("label: wrong\n"));
  await writeFuseFile(memory, "/b/data.yaml", Buffer.from("label: right\n"));
  for (const operand of ["link/../data.yaml", "/a/link/../data.yaml"]) {
    assert.deepEqual(await run(["-o", "json", ".label", operand], "", { cwd: "/a", fs: memory }), {
      status: 0, stdout: '"right"\n', stderr: "",
    });
  }
});

test("invalid raw filename is rejected before any replacement-name access", async context => {
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/�", Buffer.from("label: replacement-file\n"));
  let accessed = false;
  const native = fs;
  const lookup = native.lookup.bind(native);
  context.mock.method(native, "lookup", (...args: Parameters<typeof lookup>) => { accessed = true; return lookup(...args); });
  const argumentValues = createCommandArguments(["-o", "json", ".label", shellValueFromBytes(Uint8Array.of(255))]);
  const result = await run(argumentValues.args, "", { argumentValues, fs: fs });
  assert.deepEqual(result, { status: 2, stdout: "", stderr: "yq: cli: CLI_INVALID_UNICODE\n" });
  assert.equal(accessed, false);
});

for (const filename of ["�", "\ufeffdata.yaml", "café.yaml"]) test(`valid raw pathname retains identity: ${JSON.stringify(filename)}`, async () => {
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, `/${filename}`, Buffer.from("label: right\n"));
  const argumentValues = createCommandArguments(["-o", "json", ".label", shellValueFromBytes(Buffer.from(filename))]);
  assert.deepEqual(await run(argumentValues.args, "", { fs: fs, argumentValues }), { status: 0, stdout: '"right"\n', stderr: "" });
});

test("empty chunks charge cooperative work rather than growing retained chunk storage", async () => {
  const controller = new AbortController();
  let checkpoints = 0;
  registerYieldCheckpoint(controller.signal, () => { checkpoints++; });
  const stdin = (async function* () { for (let index = 0; index < 4096; index++) yield new Uint8Array(); })();
  assert.deepEqual(await run(["."], "", { stdin, signal: controller.signal }), { status: 0, stdout: "", stderr: "" });
  assert.ok(checkpoints > 0, "zero-byte chunks must consume work and yield");
});

test("empty producer allows timer cancellation and is returned", async () => {
  const controller = new AbortController();
  const reason = new Error("timer cancellation");
  let produced = 0;
  let closed = false;
  const source: ByteSource = (async function* () {
    try { for (; produced < 4096; produced++) yield new Uint8Array(); }
    finally { closed = true; }
  })();
  const timer = setTimeout(() => controller.abort(reason), 0);
  try {
    await assert.rejects(run(["."], "", { signal: controller.signal, stdin: source }), error => error === reason);
    assert.ok(produced < 4096);
    assert.equal(closed, true);
  } finally { clearTimeout(timer); }
});

test("empty native files release their descriptor at EOF", async context => {
  const memory = createMemoryFuseFileSystem();
  await writeFuseFile(memory, "/empty.yaml", new Uint8Array());
  const fs = memory;
  const release = context.mock.method(fs, "release");
  assert.deepEqual(await run([".", "/empty.yaml"], "", { fs }), { status: 0, stdout: "", stderr: "" });
  assert.equal(release.mock.callCount(), 1);
});

test("factories carry the command runtime identity", () => {
  assert.equal(createYqCommand().runtimeIdentity, commandRuntimeIdentity);
  assert.equal(createYqCommands()[0]!.runtimeIdentity, commandRuntimeIdentity);
});

test("empty chunk work refusal stops consumption and returns the producer", async context => {
  let produced = 0;
  let closed = false;
  let admitted = 0;
  const step = Budget.prototype.step;
  context.mock.method(Budget.prototype, "step", function (this: Budget, count = 1) {
    if (produced > 0) {
      admitted += count;
      if (admitted > 3) throw new JqLimitError("maxSteps");
    }
    return step.call(this, count);
  });
  const stdin = (async function* () {
    try { while (produced < 20) { produced++; yield new Uint8Array(); } }
    finally { closed = true; }
  })();
  assert.deepEqual(await run(["."], "", { stdin }), { status: 5, stdout: "", stderr: "yq: limit: LIMIT_MAX_STEPS\n" });
  assert.equal(produced, 4);
  assert.equal(closed, true);
});

test("empty fragments and reused buffers preserve input byte ownership", async () => {
  const buffer = Buffer.from("[1,");
  const stdin = (async function* () {
    yield buffer;
    yield new Uint8Array();
    buffer.set(Buffer.from("2]\n"));
    yield buffer;
    buffer.fill(0);
  })();
  assert.deepEqual(await run(["-o", "json", "-c", "."], "", { stdin }), { status: 0, stdout: "[1,2]\n", stderr: "" });
});

test("opt-in Shell invocation uses the owned byte carrier and corrected parser", async () => {
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/data.yaml", Buffer.from("[1, # comment\n 2]"));
  await writeFuseFile(fs, "/�", Buffer.from("replacement-file"));
  const shell = new Shell({ fs: fs }).use(yqCommands());
  try {
    const result = await shell.exec("yq -o json -c . /data.yaml");
    assert.equal(result.exitCode, 0);
    assert.equal(result.stdout, "[1,2]\n");
    assert.equal(result.stderr, "");
    const invalid = await shell.exec("yq -o json . $'\\xff'");
    assert.equal(invalid.exitCode, 2);
    assert.equal(invalid.stdout, "");
    assert.equal(invalid.stderr, "yq: cli: CLI_INVALID_UNICODE\n");
  } finally { await shell.dispose(); }
});

test("relative operands resolve from the native cwd", async () => {
  for (const [cwd, expected] of [["/", "/data.yaml"], ["/a/", "/a/data.yaml"], ["/a", "/a/data.yaml"]]) {
    const memory = createMemoryFuseFileSystem();
    await mkdirFusePath(memory, "/a");
    await writeFuseFile(memory, expected!, Buffer.from("1"));
    assert.equal((await run([".", "data.yaml"], "", { fs: memory, cwd: cwd! })).stdout, "1\n");
  }
});

test("yq parser handles empty block scalars before siblings, compact nested sequences, >1-space sequence mappings, and trailing marker spaces", async () => {
  assert.deepEqual(await run(["-o", "json", "-c", "."], "a: |\nb: 1\n"), { status: 0, stdout: "{\"a\":\"\",\"b\":1}\n", stderr: "" });
  assert.deepEqual(await run(["-o", "json", "-c", "."], "- - a\n"), { status: 0, stdout: "[[\"a\"]]\n", stderr: "" });
  assert.deepEqual(await run(["-o", "json", "-c", "."], "- - a\n  - b\n"), { status: 0, stdout: "[[\"a\",\"b\"]]\n", stderr: "" });
  assert.deepEqual(await run(["-o", "json", "-c", "."], "-   a: 1\n    b: 2\n"), { status: 0, stdout: "[{\"a\":1,\"b\":2}]\n", stderr: "" });
  assert.deepEqual(await run(["-o", "json", "-c", "."], "a: 1\n--- \nb: 2\n... \n"), { status: 0, stdout: "{\"a\":1}\n{\"b\":2}\n", stderr: "" });
});
