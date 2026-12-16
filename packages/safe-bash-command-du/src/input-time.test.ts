import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { toByteSource } from "safe-bash-contracts";
import { metadata, run, seed, trace } from "./test-helpers.js";

test("exclusion files accept stdin while explicit dash paths remain files", async () => {
  const fs = createMemoryFuseFileSystem(); await seed(fs);
  await writeFuseFile(fs, "/-", new TextEncoder().encode("tree/a\n"));
  for (const args of [["-X", "-"], ["--exclude-from=-"]]) {
    const checked = trace(fs);
    assert.deepEqual(await run(["-bc", ...args, "tree/a", "tree/sub/b"], {},
      { fs: checked.fs, stdin: toByteSource("tree/sub/b\n") }),
    { exitCode: 0, stdout: "3\ttree/a\n3\ttotal\n", stderr: "" });
    assert.ok(!checked.calls.some(call => call.path === "/-"));
  }
  assert.deepEqual(await run(["-bc", "-X", "./-", "tree/a", "tree/sub/b"], {}, { fs }),
    { exitCode: 0, stdout: "5\ttree/sub/b\n5\ttotal\n", stderr: "" });
  assert.deepEqual(await run(["-b", "-X", "-", "tree/a"], {}, { fs, stdin: toByteSource("") }),
    { exitCode: 0, stdout: "3\ttree/a\n", stderr: "" });
});

test("stdin exclusions preserve byte limits and cancellation", async () => {
  const checked = trace(createMemoryFuseFileSystem());
  const result = await run(["-b", "-X", "-", "tree"], { limits: { maxArgumentBytes: 32 } },
    { fs: checked.fs, stdin: toByteSource("a".repeat(33)) });
  assert.equal(result.exitCode, 1); assert.equal(result.stdout, "");
  assert.ok(result.stderr.includes("limit") || result.stderr.includes("maxBytes"), result.stderr);
  assert.equal(checked.calls.length, 0);
  const controller = new AbortController(), reason = new Error("stop exclusions");
  const stdin = { async *[Symbol.asyncIterator]() { yield new TextEncoder().encode("tree\n"); controller.abort(reason); } };
  await assert.rejects(run(["-b", "-X", "-", "tree"], {}, { stdin, signal: controller.signal }), error => error === reason);
});

test("NUL-delimited operands preserve whitespace, support stdin, and do not default empty input to cwd", async () => {
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/a\nb", new Uint8Array(3));
  await writeFuseFile(fs, "/-name", new Uint8Array(5));
  await writeFuseFile(fs, "/names", new TextEncoder().encode("a\nb\0-name\0"));
  for (const args of [["--files0-from=names"], ["--files0-from", "-"]]) {
    assert.deepEqual(await run(["-bc0", ...args], {}, { fs, stdin: toByteSource("a\nb\0-name\0") }),
      { exitCode: 0, stdout: "3\ta\nb\x005\t-name\x008\ttotal\0", stderr: "" });
  }
  assert.deepEqual(await run(["-b", "--files0-from=-"], {}, { fs, stdin: toByteSource("") }),
    { exitCode: 0, stdout: "", stderr: "" });
  assert.deepEqual(await run(["-b", "--files0-from=-"], {}, { fs, stdin: toByteSource("-name") }),
    { exitCode: 0, stdout: "5\t-name\n", stderr: "" });
});

test("files0 errors preserve valid operands and reject mixed command-line operands before IO", async () => {
  const fs = createMemoryFuseFileSystem(); await seed(fs);
  const result = await run(["-b", "--files0-from=-"], {}, { fs, stdin: toByteSource("\0tree/a\0") });
  assert.equal(result.exitCode, 1); assert.equal(result.stdout, "3\ttree/a\n");
  assert.ok(result.stderr.includes("zero-length"));
  const checked = trace(fs);
  const mixed = await run(["-b", "--files0-from=-", "tree"], {}, { fs: checked.fs });
  assert.equal(mixed.exitCode, 1); assert.equal(mixed.stdout, ""); assert.equal(checked.calls.length, 0);
  const dash = await run(["-b", "--files0-from=-"], {}, { fs, stdin: toByteSource("-\0") });
  assert.equal(dash.exitCode, 1); assert.ok(dash.stderr.includes("standard input"));
});

test("operand input is bounded by byte, count and path limits", async () => {
  for (const [limits, input] of [[{ maxArgumentBytes: 32 }, "a".repeat(33)], [{ maxArguments: 2 }, "a\0b\0c\0"], [{ maxPathBytes: 3 }, "long\0"]] as const) {
    const result = await run(["-b", "--files0-from=-"], { limits }, { stdin: toByteSource(input) });
    assert.equal(result.exitCode, 1); assert.ok(result.stderr.includes("limit") || result.stderr.includes("maxBytes"), result.stderr);
  }
});

test("GNU unique long abbreviations work, exact matches win and ambiguous names fail", async () => {
  const fs = createMemoryFuseFileSystem(); await seed(fs);
  assert.deepEqual(await run(["--apparent", "--human", "tree/a"], {}, { fs }),
    { exitCode: 0, stdout: "3\ttree/a\n", stderr: "" });
  assert.deepEqual(await run(["-b", "--exclude=missing", "tree/a"], {}, { fs }),
    { exitCode: 0, stdout: "3\ttree/a\n", stderr: "" });
  for (const option of ["--t", "--ex"]) {
    const result = await run([option], {}, { fs });
    assert.equal(result.exitCode, 1); assert.ok(result.stderr.includes("ambiguous"));
  }
});

test("timestamps use the newest included descendant and selected clock, including grand totals", async () => {
  const backing = createMemoryFuseFileSystem(); await seed(backing);
  const fs = metadata(backing, (stat, path) => ({ ...stat,
    mtimeNs: BigInt(path.endsWith("/b") ? 3 : path.endsWith("/a") ? 2 : 1) * 1_000_000_000n,
    atimeNs: 4_000_000_000n, ctimeNs: 5_000_000_000n }));
  assert.deepEqual(await run(["-bc", "--time", "--time-style=+%s", "tree"], {}, { fs }),
    { exitCode: 0, stdout: "5\t3\ttree/sub\n8\t3\ttree\n8\t3\ttotal\n", stderr: "" });
  assert.equal((await run(["-bs", "--time", "--exclude=*/b", "--time-style=+%s", "tree"], {}, { fs })).stdout, "3\t2\ttree\n");
  assert.equal((await run(["-bS", "--time", "--time-style=+%s", "tree"], {}, { fs })).stdout, "5\t3\ttree/sub\n3\t2\ttree\n");
  for (const [clock, seconds] of [["a", "4"], ["atime", "4"], ["access", "4"], ["use", "4"], ["ctime", "5"], ["status", "5"], ["mtime", "2"], ["modification", "2"]]) {
    assert.equal((await run(["-b", `--time=${clock}`, "--time-style=+%s", "tree/a"], {}, { fs })).stdout, `3\t${seconds}\ttree/a\n`);
  }
});

test("time styles preserve nanoseconds, timezone and explicit environment precedence", async () => {
  const backing = createMemoryFuseFileSystem(); await seed(backing);
  const fs = metadata(backing, stat => ({ ...stat, mtimeNs: 1_577_934_245_123_456_789n }));
  for (const [style, expected] of [["full-iso", "2020-01-02 03:04:05.123456789 +0000"], ["long-iso", "2020-01-02 03:04"], ["iso", "2020-01-02"], ["+%F %T", "2020-01-02 03:04:05"]]) {
    assert.deepEqual(await run(["-b", "--time", `--time-style=${style}`, "tree/a"], {}, { fs, env: { TZ: "UTC", TIME_STYLE: "+bad" } }),
      { exitCode: 0, stdout: `3\t${expected}\ttree/a\n`, stderr: "" });
  }
  assert.equal((await run(["-b", "--time", "tree/a"], {}, { fs, env: { TZ: "UTC" } })).stdout, "3\t2020-01-02 03:04\ttree/a\n");
  assert.equal((await run(["-b", "--time", "tree/a"], {}, { fs, env: { TZ: "Asia/Tokyo", TIME_STYLE: "+%H:%M" } })).stdout, "3\t12:04\ttree/a\n");
  assert.equal((await run(["-b", "--time-style=+ignored", "tree/a"], {}, { fs })).stdout, "3\ttree/a\n");
  for (const option of ["--time=bad", "--time-style=bad"]) assert.equal((await run(["-b", "--time", option, "tree/a"], {}, { fs })).exitCode, 1);
  assert.equal((await run(["-b", "--time", "--time-style=+%1000Y", "tree/a"], { limits: { maxOutputBytes: 200 } }, { fs })).exitCode, 1);
  const unknown = metadata(backing, stat => { const { mtimeNs: ignoredTime, ...rest } = stat; return rest; });
  const result = await run(["-bc", "--time", "tree/a"], {}, { fs: unknown });
  assert.equal(result.exitCode, 1); assert.equal(result.stdout, "");
});


test("operand input handles split UTF-8 and cancellation without reading file contents", async () => {
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/é", new Uint8Array(2));
  const stdin = { async *[Symbol.asyncIterator]() { for (const byte of new TextEncoder().encode("é\0")) yield Uint8Array.of(byte); } };
  assert.deepEqual(await run(["-b", "--files0-from=-"], {}, { fs, stdin }), { exitCode: 0, stdout: "2\té\n", stderr: "" });
  const controller = new AbortController(), reason = new Error("stop input");
  const aborting = { async *[Symbol.asyncIterator]() { yield new TextEncoder().encode("é\0"); controller.abort(reason); } };
  await assert.rejects(run(["-b", "--files0-from=-"], {}, { fs, stdin: aborting, signal: controller.signal }), error => error === reason);
});
