import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { FileOperation } from "safe-bash-compression-engine/file-operation";
import { run } from "./test-helpers.js";

test("gzip license output stops before input, filesystem work, or native construction", async t => {
  let inputPulls = 0;
  let fileAccesses = 0;
  const stdin = { [Symbol.asyncIterator]() { return { async next(): Promise<IteratorResult<Uint8Array>> { inputPulls++; throw new Error("unexpected input"); } }; } };
  const fs = new Proxy(createMemoryFuseFileSystem(), {
    get() { fileAccesses++; throw new Error("unexpected filesystem access"); },
  });
  const native = t.mock.method(WebAssembly, "Instance", function () { throw new Error("unexpected native construction"); });
  const planning = t.mock.method(FileOperation.prototype, "run", async () => { throw new Error("unexpected file planning"); });
  const instantiate = t.mock.method(WebAssembly, "instantiate", async () => { throw new Error("unexpected native construction"); });
  for (const args of [["--license"], ["-L"], ["--license", "--bad"], ["-LQ"], ["/input", "-ctLQ"]]) {
    const result = await run("gzip", args, stdin, { fs });
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stderr, "");
    const text = result.stdout.toString();
    assert.ok(text.includes("Safe Bash gzip"));
    assert.ok(text.includes("MIT License"));
    assert.ok(text.includes("Copyright (c) 2026 Poe Platform"));
    assert.ok(text.includes('provided "AS IS"'));
    assert.ok(text.length < 1024);
  }
  for (const name of ["gunzip", "zcat"]) {
    for (const flag of ["--license", "-L"]) {
      const result = await run(name, [flag], stdin, { fs });
      assert.equal(result.exitCode, 0, result.stderr);
      assert.ok(result.stdout.toString().includes("MIT License"));
    }
  }
  for (const args of [["--bad", "--license"], ["-QL"]]) {
    const result = await run("gzip", args, stdin, { fs });
    assert.notEqual(result.exitCode, 0);
    assert.equal(result.stdout.length, 0);
    assert.ok(result.stderr.includes(args[0] === "-QL" ? "'Q'" : "'--bad'"));
  }
  const help = await run("gzip", ["--help"], stdin, { fs });
  assert.equal(help.exitCode, 0, help.stderr);
  assert.ok(help.stdout.toString().startsWith("Usage: gzip"));
  assert.equal(inputPulls, 0);
  assert.equal(fileAccesses, 0);
  assert.equal(planning.mock.callCount(), 0);
  assert.equal(native.mock.callCount(), 0);
  assert.equal(instantiate.mock.callCount(), 0);
});

test("gzip treats --license after -- as a filename", async () => {
  const result = await run("gzip", ["--", "--license"]);
  assert.notEqual(result.exitCode, 0);
  assert.equal(result.stdout.length, 0);
  assert.ok(result.stderr.includes("--license"));
  assert.ok(!result.stderr.includes("unrecognized option"));
});
