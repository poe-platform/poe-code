import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { toByteSource } from "safe-bash-contracts";
import { Budget, type DiffPatchOptions } from "./shared.js";

function budget(options: DiffPatchOptions = {}, signal = new AbortController().signal): Budget {
  return new Budget({ command: "diff", args: [], cwd: "/", env: {}, fs: createMemoryFuseFileSystem(),
    signal, stdin: toByteSource(""), stdout: { async write() {} }, stderr: { async write() {} },
  }, options);
}

for (const text of ["x\n".repeat(10_000), "x".repeat(20_000)]) {
  test(`split charges scanning work (${text.includes("\n") ? "short lines" : "long line"})`, async () => {
    const b = budget({ maxWork: 1 });
    try { await assert.rejects(async () => b.split(text), /work limit exceeded/); }
    finally { await b.close(); }
  });
  test(`split yields for cancellation (${text.includes("\n") ? "short lines" : "long line"})`, async () => {
    const controller = new AbortController(), reason = new Error("stop splitting");
    const b = budget({}, controller.signal);
    const timer = setImmediate(() => controller.abort(reason));
    try { await assert.rejects(async () => b.split(text), error => error === reason); }
    finally { clearImmediate(timer); await b.close(); }
  });
}

test("split rejects already-aborted signals, including empty input", async () => {
  const reason = new Error("already aborted"), b = budget({}, AbortSignal.abort(reason));
  try {
    for (const text of ["", "x\n".repeat(10_000)])
      await assert.rejects(async () => b.split(text), error => error === reason);
  } finally { await b.close(); }
});

test("split preserves line endings and cumulative line limits", async () => {
  const b = budget({ maxLines: 4 });
  try {
    assert.deepEqual(await b.split(""), []);
    assert.deepEqual(await b.split("a\r\n\nlast"), ["a\r\n", "\n", "last"]);
    assert.deepEqual(await b.split("end\n"), ["end\n"]);
    await assert.rejects(async () => b.split("overflow"), /line limit exceeded/);
  } finally { await b.close(); }
});
