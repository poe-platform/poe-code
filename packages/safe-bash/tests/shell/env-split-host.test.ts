import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const scenarios = [
  "real-nested-pipeline", "export-local-cwd-parent", "prefix-assignment-before-clear",
  "binary-cursor-origin", "supplied-empty-origin", "bom-stderr-stdout",
  "parse-before-chdir-effects", "unsupported-before-chdir", "literal-single-optional-argument",
  "literal-injection-host-boundary", "shared-command-budget", "shared-output-budget",
  "shared-depth-budget", "shared-source-budget", "shared-loop-budget",
  "split-byte-cap", "split-argument-cap", "split-recursion-cap",
  "typed-cancel-cleanup-late-reject", "cleanup-failure-identity", "preabort-no-dispatch",
  "blocked-input-cancel", "fallback-keeps-context", "sink-cancel-precedence",
  "same-stream-split-does-not-consume",
];

async function runHost(selected: readonly string[], batch = false): Promise<string> {
  return new Promise<string>((resolve, reject) => {
    const current = selected.length === 1 && selected[0] === "unsupported-before-chdir";
    const bounded = selected.length === 1 && ["split-byte-cap", "split-argument-cap", "split-recursion-cap"].includes(selected[0]!);
    const host = new URL(bounded ? "./env-split-limits-host.mjs" : current ? "./env-split-current-host.mjs" : "./env-split-host.mjs", import.meta.url);
    const child = spawn(process.execPath, ["--unhandled-rejections=strict", fileURLToPath(host), ...(batch ? ["--batch", ...selected] : selected)], {
      detached: true, stdio: ["ignore", "pipe", "pipe"],
    });
    const stdout: Buffer[] = [];
    const stderr: Buffer[] = [];
    let bytes = 0;
    let failure: Error | undefined;
    const kill = () => { if (child.pid) try { process.kill(-child.pid, "SIGKILL"); } catch {} };
    const timer = setTimeout(() => { failure = new Error("env split child deadline exceeded"); kill(); }, 15000);
    for (const [stream, chunks] of [[child.stdout, stdout], [child.stderr, stderr]] as const) stream.on("data", (chunk: Buffer) => {
      chunks.push(chunk); bytes += chunk.length;
      if (bytes > 256 * 1024) { failure = new Error("env split child output limit exceeded"); kill(); }
    });
    child.on("error", error => { failure = error; });
    child.on("close", (status, signal) => {
      clearTimeout(timer); kill();
      try {
        assert.equal(failure, undefined); assert.equal(signal, null);
        assert.equal(status, 0, Buffer.concat(stderr).toString());
        assert.throws(() => process.kill(child.pid!, 0), error => (error as NodeJS.ErrnoException).code === "ESRCH");
        resolve(Buffer.concat(stdout).toString());
      } catch (error) { reject(error); }
    });
  });
}

// Reuse one process for finite cases; loops, recursive limits and delayed
// cancellation retain separate process deadlines.
const finiteScenarios = [
  ...scenarios.slice(0, 7),
  "literal-single-optional-argument", "literal-injection-host-boundary",
  "shared-command-budget", "shared-output-budget", "shared-source-budget",
  "cleanup-failure-identity", "preabort-no-dispatch", "fallback-keeps-context",
  "sink-cancel-precedence", "same-stream-split-does-not-consume",
];
const filtered = ["--test-name-pattern", "--test-skip-pattern"].some(option =>
  process.execArgv.some(argument => argument === option || argument.startsWith(`${option}=`)) || process.env.NODE_OPTIONS?.includes(option));

for (const scenario of scenarios) {
  const batch = !filtered && finiteScenarios.includes(scenario) ? finiteScenarios : undefined;
  if (batch) {
    if (batch[0] !== scenario) continue;
    test(`env split finite batch: ${scenario}`, { timeout: 6000 }, async context => {
      const output = await runHost(batch, true);
      const rows = output.trimEnd().split("\n");
      assert.equal(rows.length, batch.length);
      for (const [index, member] of batch.entries()) {
        await context.test(`env split bounded host: ${member}`, () => {
          assert.deepEqual(JSON.parse(rows[index]!), { scenario: member, passed: true });
        });
      }
    });
  } else {
    test(`env split bounded host: ${scenario}`, { timeout: 6000 }, async () => {
      const output = await runHost([scenario]);
      assert.deepEqual(JSON.parse(output), { scenario, passed: true });
    });
  }
}
