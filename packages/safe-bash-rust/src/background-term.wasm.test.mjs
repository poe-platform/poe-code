import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { createRustWasmBash } from "./index.js";

const reference = JSON.parse(readFileSync(new URL("../tests/fixtures/background-term.json", import.meta.url), "utf8"));

for (const { name, script, exitCode, stdout, stderr } of reference.cases) {
  test(`public Rust-WASM background TERM: ${name}`, { skip: !WebAssembly.Suspending }, async () => {
    const shell = await createRustWasmBash({ forceNative: true, cwd: "/workspace", limits: { maxOutputBytes: 65536 } });
    try {
      const out = await shell.exec(script, { signal: AbortSignal.timeout(4000) });
      assert.deepEqual({ exitCode: out.exitCode, stdout: out.stdout, stderr: out.stderr }, { exitCode, stdout, stderr });
      assert.equal(shell._companion, null);
    } finally {
      await shell.dispose();
    }
  });
}

test("public Rust-WASM delivers TERM after an active host sleep", { skip: !WebAssembly.Suspending, timeout: 4000 }, async t => {
  const shell = await createRustWasmBash({ forceNative: true, cwd: "/workspace" });
  const entered = Promise.withResolvers();
  const setTimeout = globalThis.setTimeout;
  t.mock.method(globalThis, "setTimeout", (run, ms, ...args) => {
    const timer = setTimeout(run, ms, ...args);
    if (ms === 120) entered.resolve();
    return timer;
  });
  shell.use({ name: "term-timer-gate", setup(host) {
    host.commands.register({ name: "timer-ready", async execute() {
      await entered.promise;
      return { exitCode: 0 };
    } });
  } });
  try {
    const out = await shell.exec(
      `{ trap 'printf cleanup:;' EXIT; trap 'exit 9' TERM; sleep 0.12; printf missed; } & timer-ready; kill -TERM "$!"; wait "$!"; printf '%s' "$?"`,
      { signal: AbortSignal.timeout(3000) },
    );
    assert.deepEqual({ exitCode: out.exitCode, stdout: out.stdout, stderr: out.stderr }, { exitCode: 0, stdout: "cleanup:9", stderr: "" });
    assert.equal(shell._companion, null);
  } finally {
    entered.resolve();
    await shell.dispose();
  }
});
