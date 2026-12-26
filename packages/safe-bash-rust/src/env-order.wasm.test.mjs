import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { createRustWasmBash } from "./index.js";

const { cases } = JSON.parse(readFileSync(new URL("../tests/fixtures/env-order.json", import.meta.url), "utf8"));

test("Rust env preserves assignment order and parent environment without a companion", async () => {
  const shell = await createRustWasmBash({ forceNative: true, env: { KEEP: "parent" } });
  try {
    const parent = await shell.exec("env");
    for (const { command, stdout } of cases) {
      const result = await shell.exec(command);
      assert.deepEqual([result.exitCode, result.stderr], [0, ""], command);
      assert.deepEqual(Buffer.from(result.stdout), Buffer.from(stdout), command);
      assert.equal((await shell.exec("env")).stdout, parent.stdout, command);
      assert.equal(shell._companion, null);
    }
  } finally { await shell.dispose(); }
});

test("Rust env assignment metadata remains bounded and cancellable", async () => {
  const shell = await createRustWasmBash({ forceNative: true });
  try {
    for (const [limit, maximum, command] of [
      ["maxExpansionFields", 4, "env -i A=one B=two C=three"],
      ["maxExpansionBytes", 16, "env -i ABCDEFGHIJKLMNOPQRST=value"],
      ["maxCommands", 1, "env -i A=one env B=two env"],
      ["maxOutputBytes", 3, "env -i A=one B=two"],
    ]) {
      await assert.rejects(shell.exec(command, { limits: { [limit]: maximum } }), {
        name: "ShellLimitError", limit,
      });
    }
    await assert.rejects(shell.exec("env -i A=one B=two", { signal: AbortSignal.abort() }),
      /abort|cancel/i);
    assert.equal((await shell.exec("env -i A=one")).stdout, "A=one\n");
    assert.equal(shell._companion, null);
  } finally { await shell.dispose(); }
});
