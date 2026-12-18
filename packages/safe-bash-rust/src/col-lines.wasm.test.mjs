import assert from "node:assert/strict";
import test from "node:test";
import {RustWasmBash} from "./index.js";
import cases from "../../safe-bash-command-col/src/lines-cases.json" with {type: "json"};

test("native WASM col line retention matches native fixtures without a bridge", async () => {
  const shell = new RustWasmBash({cwd: "/", forceNative: true});
  try {
    for (const c of cases) {
      const args = c.args.map(arg => `'${arg.replaceAll("'", "'\\''")}'`).join(" ");
      const result = await shell.exec(`col ${args}`, {stdin: c.input});
      assert.deepEqual([result.exitCode, result.stdout, result.stderr], [0, c.stdout, c.stderr], c.name);
    }
    for (const args of ["-l", "--lines", "--lines=", "-l-1", "-l1.5", "-lno", "-l4294967296", "-lbad -l1"]) {
      assert.equal((await shell.exec(`col ${args}`)).exitCode, 1, args);
    }
    const input = "a\n".repeat(65536) + "\r".repeat(65535) + "\x1b\té\bZ\n";
    const result = await shell.exec("col -bfl1", {stdin: input});
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stdout, "a\n".repeat(65536) + "\x1b9Z\n\x1b9");
    const utf8 = await shell.exec("col -bl1", {stdin: "a\n".repeat(65536) + "\r".repeat(65535) + "é\bZ\n"});
    assert.deepEqual([utf8.exitCode, utf8.stdout, utf8.stderr], [0, "a\n".repeat(65536) + "Z\n", ""]);
    assert.equal(shell._companion, null);
  } finally {await shell.dispose();}
});

test("native WASM col releases retained bytes without resetting total limits", async () => {
  const shell = new RustWasmBash({cwd: "/", forceNative: true});
  try {
    const stdin = "abcdef\n".repeat(180000);
    const result = await shell.exec("col -l1", {stdin});
    assert.deepEqual([result.exitCode, result.stdout, result.stderr], [0, stdin, ""]);
    // Isolate the record cap from the independent working-memory allowance.
    const retained = await shell.exec("col -l200000", {stdin, limits: {maxMemoryBytes: 1024 * 1024 * 1024}});
    assert.equal(retained.exitCode, 1);
    assert.match(retained.stderr, /record limit exceeded/u);
    await assert.rejects(shell.exec("col -l1", {stdin, limits: {maxOutputBytes: 1000}}),
      {name: "ShellLimitError", limit: "maxOutputBytes"});
    await assert.rejects(shell.exec("col -l1", {stdin, limits: {maxInputBytes: 1000}}),
      {name: "ShellLimitError", limit: "maxInputBytes"});
    assert.equal(shell._companion, null);
  } finally {await shell.dispose();}
});

test("native WASM col admits retained rows and overstrikes against working memory", async () => {
  const shell = new RustWasmBash({cwd: "/", forceNative: true});
  try {
    for (const [command, stdin, stdout] of [
      ["col -bx", "a\n", "a\n"],
      ["col -bx", "a".repeat(1024) + "\n", "a".repeat(1024) + "\n"],
      ["col -x", "a\b".repeat(1024) + "z\n", "a\b".repeat(1024) + "z\n"],
    ]) {
      for (const maxMemoryBytes of [0, Buffer.byteLength(stdin), Buffer.byteLength(stdin) * 4 + 512]) {
        await assert.rejects(shell.exec(command, {stdin, limits: {maxMemoryBytes}}),
          {name: "ShellLimitError", limit: "maxMemoryBytes"});
      }
      const result = await shell.exec(command, {stdin, limits: {maxMemoryBytes: 4 * 1024 * 1024}});
      assert.deepEqual([result.exitCode, result.stdout, result.stderr], [0, stdout, ""]);
    }
    assert.equal(shell._companion, null);
  } finally {await shell.dispose();}
});
