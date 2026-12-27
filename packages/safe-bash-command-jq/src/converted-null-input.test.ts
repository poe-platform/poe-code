import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem, FsError } from "@poe-code/safe-fs/core";
import { toByteSource } from "safe-bash-contracts";
import { resolveJqLimits } from "safe-bash-query-engine/limits";
import { executeJq } from "./jq.js";

for (const stage of ["convert", "read"] as const) test(`null input publishes before ${stage} rejects with an upstream error`, async () => {
  const failure = new SyntaxError("invalid upstream document");
  for (const flags of [[], ["--unbuffered"]]) {
    const events: string[] = [], fs = createMemoryFuseFileSystem();
    try {
      await assert.rejects(executeJq({
        command: "jq", args: [...flags, "-n", "42"], cwd: "/", env: {}, fs,
        stdin: toByteSource("ignored"), signal: new AbortController().signal,
        stdout: { async write(bytes) { events.push(new TextDecoder().decode(bytes)); await Promise.resolve(); events.push("written"); } },
        stderr: { async write() { assert.fail("upstream errors must retain their owner"); } },
      }, resolveJqLimits(), async () => {
        events.push("convert");
        if (stage === "convert") throw failure;
        return { async *[Symbol.asyncIterator]() { events.push("read"); yield new TextEncoder().encode("null\n"); throw failure; } };
      }), error => error === failure);
      assert.deepEqual(events, ["42\n", "written", "convert", ...(stage === "read" ? ["read"] : [])]);
    } finally { await fs.destroy(); }
  }
});

test("null input preserves finite budget failures and output before upstream errors", async () => {
  const failure = new Error("upstream failed");
  const boundaries = [
    ...Array.from({ length: 60 }, (_, i) => ({ maxSteps: i + 1 })),
    ...[1, 2, 3, 4, 8].flatMap(n => [{ maxOutputBytes: n }, { maxResults: n }, { maxValueBytes: n }]),
  ];
  for (const limits of boundaries) {
    const observations = [];
    for (const flags of [[], ["--unbuffered"]]) {
      const fs = createMemoryFuseFileSystem(), events: string[] = [];
      try {
        const result = await executeJq({
          command: "jq", args: [...flags, "-n", "42"], cwd: "/", env: {}, fs,
          stdin: toByteSource("ignored"), signal: new AbortController().signal,
          stdout: { async write(bytes) { events.push("stdout:" + new TextDecoder().decode(bytes)); } },
          stderr: { async write(bytes) { events.push("stderr:" + new TextDecoder().decode(bytes)); } },
        }, resolveJqLimits({ maxSteps: 1000, maxOutputBytes: 64, maxResults: 2, maxValueBytes: 64, ...limits }), async () => {
          events.push("convert"); throw failure;
        }).catch(error => { assert.equal(error, failure); return error; });
        observations.push({ result, events });
      } finally { await fs.destroy(); }
    }
    assert.deepEqual(observations[0], observations[1], JSON.stringify(limits));
  }
});

for (const completion of ["resolve", "reject", "abort"] as const) test(`null input waits for its sink before conversion (${completion})`, async () => {
  const controller = new AbortController(), reason = new FsError("EPIPE"), upstream = new Error("upstream failed");
  const fs = createMemoryFuseFileSystem(), events: string[] = [], chunks: Uint8Array[] = [];
  let resolve!: () => void, reject!: (error: Error) => void, started!: () => void;
  const pending = new Promise<void>((done, fail) => { resolve = done; reject = fail; });
  const writing = new Promise<void>(done => { started = done; });
  let settled = false;
  const running = executeJq({
    command: "jq", args: ["-n", "42"], cwd: "/", env: {}, fs,
    stdin: toByteSource("ignored"), signal: controller.signal,
    stdout: { write(bytes) { chunks.push(bytes); events.push("write"); started(); return pending; } },
    stderr: { async write() { assert.fail("sink and upstream failures must not become jq diagnostics"); } },
  }, resolveJqLimits(), async () => { events.push("convert"); throw upstream; })
    .then(result => { settled = true; return result; }, error => { settled = true; return error; });
  try {
    await Promise.race([writing, running]);
    assert.equal(settled, false);
    assert.deepEqual(events, ["write"]);
    if (completion === "resolve") resolve();
    else if (completion === "reject") reject(reason);
    else { controller.abort(reason); reject(new Error("late sink failure")); }
    assert.equal(await running, completion === "resolve" ? upstream : reason);
    assert.deepEqual(events, completion === "resolve" ? ["write", "convert"] : ["write"]);
    assert.equal(Buffer.concat(chunks).toString(), "42\n");
  } finally { controller.abort(reason); resolve(); await running; await fs.destroy(); }
});
