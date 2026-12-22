import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { createCommandArguments, toByteSource, type CommandContext } from "safe-bash-contracts";
import { createVersionsCommand, createVersionsCommands, versionsCommands } from "./index.js";
import type { VersionsBackend, VersionsCommandsOptions } from "./types.js";

const encoder = new TextEncoder();
function fixture() {
  const calls: unknown[][] = [];
  const content = new Map<number | undefined, Uint8Array>([
    [2, encoder.encode("old\n")], [7, encoder.encode("new\n")], [undefined, encoder.encode("working\n")],
  ]);
  const backend: VersionsBackend = {
    async *log(path, options, context) {
      calls.push(["log", path, options, context.cwd]);
      for (const revision of [7, 2]) if (revision < (options.beforeRevision ?? Infinity)) yield {
        revision, date: "2026-12-17T12:00:00Z", author: "worker", message: "Saved file",
        changes: [{ action: "M", path: "/work/a" }],
      };
    },
    async info(path) {
      calls.push(["info", path]);
      return { path, kind: "file", revision: 7, date: "2026-12-17T12:00:00Z", size: 8, currentVersion: "identity:g7" };
    },
    async read(path, revision, maxBytes) {
      calls.push(["read", path, revision, maxBytes]);
      const value = content.get(revision);
      if (!value) throw new Error("revision not found");
      return value;
    },
    async restore(path, revision, expectedVersion, maxBytes) {
      calls.push(["restore", path, revision, expectedVersion, maxBytes]);
    },
  };
  return { backend, calls, content };
}

async function run(args: string[], options: VersionsCommandsOptions = {}, signal = new AbortController().signal, checks: Pick<CommandContext, "checkBudget" | "inputBudget"> = {}) {
  const stdout: Uint8Array[] = [], stderr: Uint8Array[] = [];
  const fs = createMemoryFuseFileSystem();
  const values = createCommandArguments(args);
  try {
    const result = await createVersionsCommand(options).execute({
      command: "versions", args: values.args, argumentValues: values, cwd: "/work", env: {}, fs,
      stdin: toByteSource(""), signal, ...checks,
      stdout: { async write(bytes) { stdout.push(bytes.slice()); } },
      stderr: { async write(bytes) { stderr.push(bytes.slice()); } },
    });
    return { ...result, bytes: Buffer.concat(stdout), stdout: Buffer.concat(stdout).toString(), stderr: Buffer.concat(stderr).toString() };
  } finally { await fs.destroy(); }
}

test("log defaults to cwd, limits the stream and includes changed paths only with -v", async () => {
  const { backend, calls } = fixture();
  const result = await run(["log", "-l", "1", "-v"], { backend });
  assert.equal(result.exitCode, 0, result.stderr);
  assert.match(result.stdout, /r7 \| worker \| 2026-12-17T12:00:00Z/);
  assert.match(result.stdout, /M \/work\/a/);
  assert.doesNotMatch(result.stdout, /r2/);
  assert.equal(calls[0]?.[1], "/work");
  const plain = await run(["log", "dir"], { backend });
  assert.equal(calls.at(-1)?.[1], "/work/dir");
  assert.doesNotMatch(plain.stdout, /M \/work\/a/);
  assert.match(plain.stdout, /r2/);
});

test("cat preserves every binary byte and passes the read bound", async () => {
  const { backend, content, calls } = fixture();
  const bytes = Uint8Array.of(0, 255, 128, 13, 10, 239, 187, 191);
  content.set(2, bytes);
  const result = await run(["cat", "-r", "2", "a"], { backend, limits: { maxInputBytes: 8 } });
  assert.equal(result.exitCode, 0, result.stderr);
  assert.deepEqual(result.bytes, Buffer.from(bytes));
  assert.deepEqual(calls, [["read", "/work/a", 2, 8]]);
});

test("info describes files and directories without exposing the concurrency token", async () => {
  const { backend } = fixture();
  const result = await run(["info", "a"], { backend });
  assert.equal(result.exitCode, 0);
  assert.match(result.stdout, /Path: \/work\/a\nNode Kind: file\nRevision: 7\n/);
  assert.match(result.stdout, /Size: 8/);
  assert.doesNotMatch(result.stdout, /identity:g7/);
  backend.info = async path => ({ path, kind: "directory", revision: 7, date: "today", currentVersion: "g7" });
  assert.match((await run(["info", "."], { backend })).stdout, /Node Kind: directory/);
});

test("diff supports historical/current, two revisions and sparse change revisions", async () => {
  const { backend, calls } = fixture();
  for (const [flags, old, next] of [
    [["-r", "2"], "old", "working"], [["-r", "2:7"], "old", "new"], [["-c", "7"], "old", "new"],
  ] as const) {
    const result = await run(["diff", ...flags, "a"], { backend });
    assert.equal(result.exitCode, 0, result.stderr);
    assert.match(result.stdout, /@@/);
    assert.ok(result.stdout.includes(`-${old}\n+${next}\n`), result.stdout);
  }
  assert.ok(calls.some(call => call[0] === "log" && (call[2] as { beforeRevision: number }).beforeRevision === 7));
  assert.ok(!calls.some(call => call[0] === "read" && call[2] === 6));
  const first = await run(["diff", "-c", "2", "a"], { backend });
  assert.equal(first.exitCode, 0, first.stderr);
  assert.match(first.stdout, /\+old\n/);
  assert.equal((await run(["diff", "-r", "2:2", "a"], { backend })).stdout, "");
});

test("restore passes a fresh concurrency guard and propagates conflict without retry", async () => {
  const { backend, calls } = fixture();
  assert.equal((await run(["restore", "-r", "2", "a"], { backend })).exitCode, 0);
  assert.deepEqual(calls.slice(0, 2), [["info", "/work/a"], ["restore", "/work/a", 2, "identity:g7", 16 * 1024 * 1024]]);
  let attempts = 0;
  backend.restore = async () => { attempts++; throw new Error("file changed concurrently"); };
  const conflict = await run(["restore", "-r", "2", "a"], { backend });
  assert.equal(conflict.exitCode, 1);
  assert.match(conflict.stderr, /file changed concurrently/);
  assert.equal(attempts, 1);
});

test("invalid syntax never calls the backend; help works without a backend", async () => {
  const { backend, calls } = fixture();
  for (const args of [[], ["unknown"], ["cat", "a"], ["cat", "-r", "0", "a"], ["cat", "-r", "2x", "a"],
    ["cat", "-r", "9007199254740992", "a"], ["diff", "-r", "2:7:9", "a"],
    ["diff", "-r", "2", "-c", "7", "a"], ["restore", "-r", "2:7", "a"],
    ["info", "-v", "a"], ["log", "-l", "0"], ["log", "a", "b"], ["info", ""], ["info", "a\0b"]]) {
    assert.equal((await run(args, { backend })).exitCode, 1, args.join(" "));
  }
  assert.deepEqual(calls, []);
  assert.equal((await run(["--help"])).exitCode, 0);
  assert.match((await run(["info", "a"])).stderr, /backend/);
  assert.equal((await run(["cat", "-r2", "--", "-name"], { backend })).exitCode, 0);
  assert.equal(calls.at(-1)?.[1], "/work/-name");
});

test("revision and limit diagnostics reject malformed numbers before calling the backend", async () => {
  const { backend, calls } = fixture();
  for (const [command, flag] of [["cat", "-r"], ["restore", "-r"], ["diff", "-r"], ["diff", "-c"], ["log", "-l"]]) {
    for (const [values, message] of [
      [["", "１", "١", "🍌", "\ud800", " 2", "2 ", "2\n", "+2", "-2", "2.0", "2e0"], "expected a positive revision or limit"],
      [["0", "000", "9007199254740992", "9".repeat(400)], "expected a positive safe integer revision or limit"],
    ] as const) {
      for (const value of values) {
        const result = await run([command!, flag!, value, "a"], { backend });
        assert.equal(result.exitCode, 1);
        assert.equal(result.stdout, "");
        assert.equal(result.stderr, `versions: ${message}\n`);
      }
    }
    assert.equal((await run([command!, flag!], { backend })).stderr, "versions: expected a positive revision or limit\n");
  }
  assert.deepEqual(calls, []);
});

test("invalid ranges take precedence over invalid numbers and empty pieces", async () => {
  const { backend, calls } = fixture();
  for (const command of ["cat", "restore", "diff"]) {
    for (const value of ["::", "bad:2:3", "9007199254740992::", ":".repeat(4096),
      ...(command === "diff" ? [] : [":", "bad:2", "2:"])]) {
      const result = await run([command, "-r", value, "a"], { backend });
      assert.equal(result.exitCode, 1);
      assert.equal(result.stdout, "");
      assert.equal(result.stderr, "versions: invalid revision range\n");
    }
  }
  for (const value of [":", ":2", "2:", "2:１", "2: 7"]) {
    const result = await run(["diff", "-r", value, "a"], { backend });
    assert.equal(result.exitCode, 1);
    assert.equal(result.stdout, "");
    assert.equal(result.stderr, "versions: expected a positive revision or limit\n");
  }
  assert.deepEqual(calls, []);
});

test("leading zeros and maximum safe revisions reach the backend as numbers", async () => {
  const { backend, calls, content } = fixture();
  content.set(Number.MAX_SAFE_INTEGER, encoder.encode("last\n"));
  for (const value of ["0002", "0".repeat(4096) + "2", String(Number.MAX_SAFE_INTEGER)]) {
    calls.length = 0;
    const result = await run(["cat", `-r${value}`, "a"], { backend, limits: { maxInputBytes: 8 } });
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stdout, value.endsWith("2") ? "old\n" : "last\n");
    assert.equal(result.stderr, "");
    assert.deepEqual(calls, [["read", "/work/a", Number(value), 8]]);
  }
  calls.length = 0;
  assert.equal((await run(["restore", "-r0002", "a"], { backend })).exitCode, 0);
  assert.deepEqual(calls, [["info", "/work/a"], ["restore", "/work/a", 2, "identity:g7", 16 * 1024 * 1024]]);
  for (const flags of [["-r0002:0007"], ["-c0007"]]) {
    calls.length = 0;
    const result = await run(["diff", ...flags, "a"], { backend });
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stderr, "");
    assert.ok(result.stdout.includes("-old\n+new\n"));
    assert.deepEqual(calls.filter(call => call[0] === "read").map(call => call[2]), [2, 7]);
  }
});

test("log limits preserve numeric conversion and configured bounds", async () => {
  const { backend, calls } = fixture();
  for (const value of ["0001", "0".repeat(4096) + "1", "9007199254740991"]) {
    calls.length = 0;
    const result = await run(["log", `-l${value}`], { backend, limits: { maxEntries: Number.MAX_SAFE_INTEGER } });
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stderr, "");
    assert.deepEqual(calls, [["log", "/work", { limit: Number(value), verbose: false, maxOutputBytes: 16 * 1024 * 1024 }, "/work"]]);
    assert.equal(result.stdout.includes("r2 |"), Number(value) > 1);
  }
  calls.length = 0;
  const result = await run(["log", "-l0003"], { backend, limits: { maxEntries: 2 } });
  assert.equal(result.exitCode, 1);
  assert.equal(result.stdout, "");
  assert.equal(result.stderr, "versions: log limit exceeds entry limit\n");
  assert.deepEqual(calls, []);
});

test("limits bound input, output, history and diff work", async () => {
  const { backend } = fixture();
  for (const [args, limits, message] of [
    [["cat", "-r", "2", "a"], { maxInputBytes: 2 }, /input/],
    [["cat", "-r", "2", "a"], { maxOutputBytes: 2 }, /output/],
    [["log"], { maxOutputBytes: 10 }, /output/],
    [["log", "-l", "3"], { maxEntries: 2 }, /limit/],
    [["diff", "-r", "2:7", "a"], { maxWork: 1 }, /work limit/],
  ] as const) {
    const result = await run([...args], { backend, limits });
    assert.equal(result.exitCode, 1, args.join(" "));
    assert.match(result.stderr, message);
  }
  assert.throws(() => createVersionsCommand({ limits: { maxEntries: Infinity } }), /limit/);
  assert.throws(() => createVersionsCommand({ limits: { maxWork: 0 } }), /limit/);
});

test("cancellation propagates its reason and does not start or continue backend work", async () => {
  const { backend, calls } = fixture();
  const controller = new AbortController();
  const reason = new Error("cancelled");
  controller.abort(reason);
  await assert.rejects(run(["info", "a"], { backend }, controller.signal), error => error === reason);
  assert.deepEqual(calls, []);
  const during = new AbortController();
  backend.info = async path => { during.abort(reason); return { path, kind: "file", revision: 7, date: "today", currentVersion: "g7" }; };
  await assert.rejects(run(["restore", "-r", "2", "a"], { backend }, during.signal), error => error === reason);
  assert.deepEqual(calls, []);
});

test("plugin exposes a single versions command with replacement ownership", () => {
  assert.deepEqual(createVersionsCommands().map(command => command.name), ["versions"]);
  const calls: unknown[] = [];
  const host = { commands: { has: () => true, register: (...args: unknown[]) => calls.push(args) } };
  assert.throws(() => versionsCommands().setup(host as never), /already registered/);
  assert.deepEqual(calls, []);
  versionsCommands({ replace: true }).setup(host as never);
  assert.equal(calls.length, 1);
});

test("history iterators close on limit and output failure", async () => {
  const { backend } = fixture();
  let closed = 0, yielded = 0;
  backend.log = async function* () {
    try {
      for (let revision = 10; revision > 0; revision--) { yielded++; yield { revision, date: "today" }; }
    } finally { closed++; }
  };
  assert.equal((await run(["log", "-l1"], { backend })).exitCode, 0);
  assert.equal(yielded, 1);
  assert.equal(closed, 1);
  assert.equal((await run(["log"], { backend, limits: { maxOutputBytes: 1 } })).exitCode, 1);
  assert.equal(yielded, 2);
  assert.equal(closed, 2);
});

test("an empty log that completes after cancellation preserves the cancellation reason", async () => {
  const { backend } = fixture();
  const controller = new AbortController(), reason = new Error("cancelled at EOF");
  backend.log = () => ({ [Symbol.asyncIterator]() { return { async next() { controller.abort(reason); return { done: true, value: undefined }; } }; } });
  await assert.rejects(run(["log"], { backend }, controller.signal), error => error === reason);
});

test("diff handles binary, missing revisions, no final newline, and reversed ranges", async () => {
  const { backend, content } = fixture();
  content.set(2, Uint8Array.of(0, 255));
  content.set(7, Uint8Array.of(0, 254));
  const binary = await run(["diff", "-r2:7", "a"], { backend });
  assert.equal(binary.exitCode, 0, binary.stderr);
  assert.match(binary.stdout, /Binary files .* differ/);
  content.set(2, encoder.encode("old"));
  content.set(7, encoder.encode("new"));
  const reversed = await run(["diff", "-r7:2", "a"], { backend });
  assert.equal(reversed.exitCode, 0, reversed.stderr);
  assert.match(reversed.stdout, /-new\n/);
  assert.match(reversed.stdout, /\+old\n/);
  assert.match(reversed.stdout, /No newline at end of file/);
  const missing = await run(["diff", "-r999:2", "a"], { backend });
  assert.equal(missing.exitCode, 1);
  assert.equal(missing.stdout, "");
  assert.match(missing.stderr, /revision not found/);
});

test("displayed backend fields, labels and errors escape control characters", async () => {
  const { backend } = fixture();
  const unsafe = "value\x1b[2J\nforged\trow\r\x7f";
  backend.log = async function* () { yield { revision: 7, date: unsafe, author: unsafe, message: unsafe, changes: [{ action: "M", path: unsafe }] }; };
  backend.info = async () => ({ path: unsafe, kind: "file", revision: 7, date: unsafe, currentVersion: "g7" });
  for (const args of [["log", "-v"], ["info", "a"], ["diff", "-r2:7", unsafe]]) {
    const result = await run(args, { backend });
    assert.equal(result.exitCode, 0, result.stderr);
    assert.doesNotMatch(result.stdout, /[\x1b\x7f\r\t]/);
    assert.ok(result.stdout.includes("\\nforged\\trow\\r\\177"), result.stdout);
    assert.ok(!result.stdout.includes("\nforged"));
  }
  backend.read = async () => { throw new Error(unsafe); };
  const failed = await run(["cat", "-r2", "a"], { backend });
  assert.equal(failed.exitCode, 1);
  assert.doesNotMatch(failed.stderr, /[\x1b\x7f\r\t]/);
  assert.ok(!failed.stderr.includes("\nforged"));
});

test("backend bytes and revision numbers are validated", async () => {
  const { backend } = fixture();
  backend.read = async () => "not bytes" as unknown as Uint8Array;
  const invalidBytes = await run(["cat", "-r2", "a"], { backend });
  assert.equal(invalidBytes.exitCode, 1);
  assert.match(invalidBytes.stderr, /bytes/);
  for (const revision of [0, -1, 1.5, NaN, Infinity, Number.MAX_SAFE_INTEGER + 1, "7\nforged" as unknown as number]) {
    backend.log = async function* () { yield { revision, date: "today" }; };
    backend.info = async path => ({ path, kind: "file", revision, date: "today", currentVersion: "g7" });
    for (const args of [["log"], ["info", "a"], ["restore", "-r2", "a"]]) {
      const result = await run(args, { backend });
      assert.equal(result.exitCode, 1);
      assert.match(result.stderr, /revision/);
    }
  }
});

test("host budgets are checked before/after backend calls and during log iteration", async () => {
  const { backend, calls } = fixture();
  const reason = { budget: "expired" };
  let expired = true;
  const checkBudget = () => { if (expired) { expired = false; throw reason; } };
  await assert.rejects(run(["info", "a"], { backend }, undefined, { checkBudget }), error => error === reason);
  assert.deepEqual(calls, []);
  backend.read = async () => { expired = true; return new Uint8Array(); };
  await assert.rejects(run(["cat", "-r2", "a"], { backend }, undefined, { checkBudget }), error => error === reason);
  backend.log = async function* () { for (const revision of [7, 2]) { expired = true; yield { revision, date: "today" }; } };
  await assert.rejects(run(["log"], { backend }, undefined, { checkBudget }), error => error === reason);
});

test("budget reasons thrown inside backend work and input admission propagate unchanged", async () => {
  const { backend } = fixture();
  const reason = new Error("host quota exceeded");
  let checks = 0;
  backend.read = async (_path, _revision, _max, context) => { context.checkBudget?.(); return new Uint8Array(); };
  await assert.rejects(run(["cat", "-r2", "a"], { backend }, undefined, {
    checkBudget() { if (++checks === 3) throw reason; },
  }), error => error === reason);
  await assert.rejects(run(["cat", "-r2", "a"], { backend }, undefined, {
    inputBudget: { maxBytes: 100, check() { throw reason; } },
  }), error => error === reason);
});

test("restore rejects missing files before mutation and never retries a deleted target", async () => {
  const { backend, calls } = fixture();
  backend.info = async () => { throw new Error("file not found"); };
  assert.equal((await run(["restore", "-r2", "a"], { backend })).exitCode, 1);
  assert.deepEqual(calls, []);
});

test("diff preserves a host input-budget failure raised inside the reused engine", async () => {
  const { backend } = fixture();
  const reason = { budget: "diff input" };
  let admissions = 0;
  await assert.rejects(run(["diff", "-r2:7", "a"], { backend }, undefined, {
    inputBudget: { maxBytes: 100, check() { if (++admissions === 3) throw reason; } },
  }), error => error === reason);
});
