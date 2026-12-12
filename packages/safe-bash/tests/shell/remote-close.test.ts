import assert from "node:assert/strict";
import { test } from "node:test";
import { bundleProbe } from "./bundle-probe.js";
import { runRemoteCloseChild } from "./remote-close-child.js";

const probes = new Map<string, Promise<string>>();

for (const scenario of [
  "transport", "pipefail", "middle", "middle-status", "nested-invoke", "redirect", "group",
  "consumer-rejection", "consumer-status",
  "late-read-rejection", "iterator-return", "caller-abort", "budget-abort",
  "completed-success", "completed-failure", "completed-rejection", "delayed-no-write",
  "closed-before-write", "zero-byte-no-write",
  "first-read-head-zero", "first-read-local-unenrolled-controlled", "first-read-local-owned",
  "first-read-s3", "first-read-webdav", "first-read-curl-body", "first-read-curl-headers",
  "first-read-webdav-body-acquired", "first-read-curl-body-acquired", "first-read-required-destinations",
]) {
  test(`hard-deadline pipeline close: ${scenario}`, async context => {
    const entry = new URL(scenario.startsWith("first-read-") ? "./first-read-probe.ts" : "./remote-close-probe.ts", import.meta.url);
    const target = "es2022";
    const key = JSON.stringify([entry.href, target]);
    let prepared = probes.get(key);
    if (prepared === undefined) {
      prepared = bundleProbe(entry, target);
      probes.set(key, prepared);
    }
    const result = await runRemoteCloseChild(["--unhandled-rejections=strict", "--input-type=module", "-", scenario], await prepared);
    const { pid, status, signal, timedOut, oversized, residual, residualAtClose, closeElapsedMs, elapsedMs, stdout, stderr } = result;
    context.diagnostic(JSON.stringify({ scenario, pid, status, signal, timedOut, oversized, residual, residualAtClose, closeElapsedMs, elapsedMs,
      ...(scenario.startsWith("first-read-") ? { stdout, stderr } : {}),
    }));
    assert.equal(residual, false, `${scenario}: residual child process group was stopped`);
    assert.equal(timedOut, false, `${scenario}: hard 3000ms deadline; ${stderr}`);
    assert.equal(oversized, false, `${scenario}: output exceeded 1 MiB`);
    assert.equal(result.signal, null, `${scenario}: child terminated by ${result.signal}`);
    assert.equal(result.status, 0, `${scenario}: ${stderr}`);
    assert.match(stdout, /: passed/u);
  });
}
