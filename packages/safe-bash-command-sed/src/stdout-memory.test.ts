import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { PublicDiagnostic } from "safe-bash-contracts/diagnostics";
import { Budget } from "safe-bash-io-engine/commands/text-programs/shared";
import { createSedCommand } from "./index.js";

for (const script of ["", "s/alpha/omega/"]) {
  test(`sed hands full oversized output to async sinks: ${script || "no-op"}`, async t => {
    const fs = createMemoryFuseFileSystem();
    t.after(() => fs.destroy());
    const payload = new Uint8Array(65536).fill(120);
    const encoder = new TextEncoder();
    const chunks: Uint8Array[] = [];
    const from = t.mock.method(Uint8Array, "from");
    let pulls = 0;
    const result = await createSedCommand().execute({
      command: "sed", args: [script], cwd: "/", env: { LC_ALL: "C" }, fs,
      signal: new AbortController().signal,
      stdin: (async function* () {
        for (let line = 0; line < 3; line++) {
          pulls++; yield encoder.encode("alpha ");
          pulls++; yield payload;
          pulls++; yield payload;
          pulls++; yield encoder.encode("\n");
        }
      })(),
      stdout: { async write(chunk) {
        const before = pulls;
        await Promise.resolve();
        assert.equal(pulls, before);
        chunks.push(chunk);
      } },
      stderr: { async write() { assert.fail("unexpected diagnostic"); } },
    });
    assert.equal(result.exitCode, 0);
    assert.equal(chunks.length, 3);
    for (const chunk of chunks) {
      assert.equal(chunk.byteOffset, 0);
      assert.equal(chunk.buffer.byteLength, chunk.byteLength);
      assert.equal(new TextDecoder().decode(chunk), `${script ? "omega" : "alpha"} ${"x".repeat(131072)}\n`);
    }
    assert.notEqual(chunks[0]!.buffer, chunks[1]!.buffer);
    const copied = from.mock.calls.filter(call => {
      const value = call.arguments[0];
      return value instanceof Uint8Array && value.length > 65536;
    });
    assert.equal(copied.length, 0, "copied oversized output that can transfer ownership");
  });
}

for (const maxSteps of [962243, 962242]) {
  test(`sed preserves fused substitution capacity and step limit ${maxSteps}`, async t => {
    const fs = createMemoryFuseFileSystem();
    t.after(() => fs.destroy());
    const encoder = new TextEncoder(), replacement = "q".repeat(70000);
    const chunks: Uint8Array[] = [];
    let steps = 0, stderr = "";
    const step = Budget.prototype.step;
    t.mock.method(Budget.prototype, "step", function (this: Budget, count = 1) {
      steps += count;
      return step.call(this, count);
    });
    const result = await createSedCommand({ maxBufferBytes: 300000, maxSteps }).execute({
      command: "sed", args: [`s/^alpha/${replacement}/;s/x/y/`], cwd: "/", env: { LC_ALL: "C.UTF-8" }, fs,
      signal: new AbortController().signal,
      stdin: (async function* () {
        yield encoder.encode(`alpha ${"x".repeat(131072)}\n`);
        yield encoder.encode("alphax\n");
      })(),
      stdout: { async write(chunk) { chunks.push(chunk); } },
      stderr: { async write(chunk) { stderr += new TextDecoder().decode(chunk); } },
    });
    // Recorded before transferring stdout ownership; a smaller replacement
    // buffer makes the second row retry substitution and spend extra steps.
    assert.equal(steps, 962243);
    assert.equal(new TextDecoder().decode(chunks[0]), `${replacement} y${"x".repeat(131071)}\n`);
    if (maxSteps === 962243) {
      assert.equal(result.exitCode, 0);
      assert.deepEqual(chunks.map(chunk => chunk.length), [201074, 70002]);
      assert.equal(new TextDecoder().decode(chunks[1]), `${replacement}y\n`);
      assert.equal(stderr, "");
    } else {
      assert.equal(result.exitCode, 1);
      assert.deepEqual(chunks.map(chunk => chunk.length), [201074]);
      assert.equal(stderr, "sed: execution step limit exceeded\n");
    }
  });
}

for (const fallback of [false, true]) for (const failure of ["read", "quota", "abort"] as const) {
  test(`sed preserves partial oversized output on ${failure}, sync fallback=${fallback}`, async t => {
    const fs = createMemoryFuseFileSystem();
    t.after(() => fs.destroy());
    const encoder = new TextEncoder(), text = "alpha " + "x".repeat(131072) + "\n";
    const controller = new AbortController(), reason = new PublicDiagnostic(`controlled ${failure}`);
    const chunks: Uint8Array[] = [];
    let closed = false, pulls = 0, writes = 0, syncCalls = 0, stderr = "";
    const run = async () => createSedCommand().execute({
      command: "sed", args: [""], cwd: "/", env: { LC_ALL: "C" }, fs, signal: controller.signal,
      stdin: (async function* () {
        try {
          pulls++; yield encoder.encode(text);
          if (failure === "read") throw reason;
          pulls++; yield encoder.encode(text);
        } finally { closed = true; }
      })(),
      stdout: {
        ...(fallback ? { writeSync(chunk: Uint8Array) { syncCalls++; chunk.fill(0); return false; } } : {}),
        async write(chunk) {
          writes++;
          if (writes === 2) {
            if (failure === "abort") {
              controller.abort(reason);
              await new Promise<void>(() => {});
            }
            // Reject the whole second write when the sink's output quota is full.
            throw reason;
          }
          chunks.push(chunk);
        },
      },
      stderr: { async write(chunk) { stderr += new TextDecoder().decode(chunk); } },
    });
    if (failure === "abort") {
      await assert.rejects(run, error => error === reason);
      assert.equal(stderr, "");
    } else {
      assert.equal((await run()).exitCode, 4);
      assert.equal(stderr, `sed: controlled ${failure}\n`);
    }
    assert.equal(closed, true);
    assert.equal(pulls, failure === "read" ? 1 : 2);
    assert.equal(writes, pulls);
    assert.equal(syncCalls, fallback ? writes : 0);
    assert.equal(chunks.length, 1);
    assert.equal(new TextDecoder().decode(chunks[0]), text);
  });
}

for (const flags of [["-u"], ["-z"], ["-u", "-z"]]) {
  test(`sed preserves oversized Unicode writes with ${flags.join(" ")}`, async t => {
    const fs = createMemoryFuseFileSystem();
    t.after(() => fs.destroy());
    const separator = flags.includes("-z") ? "\0" : "\n";
    const encoder = new TextEncoder(), chunks: Uint8Array[] = [];
    const result = await createSedCommand().execute({
      command: "sed", args: [...flags, "s/é/😀/g"], cwd: "/", env: { LC_ALL: "C.UTF-8" }, fs,
      signal: new AbortController().signal,
      stdin: (async function* () {
        yield encoder.encode("é".repeat(40000) + separator);
        assert.equal(chunks.length, 1);
        yield encoder.encode("é" + separator);
      })(),
      stdout: { async write(chunk) { chunks.push(chunk); } },
      stderr: { async write() { assert.fail("unexpected diagnostic"); } },
    });
    assert.equal(result.exitCode, 0);
    assert.deepEqual(chunks.map(chunk => chunk.length), [160001, 5]);
    assert.equal(new TextDecoder().decode(chunks[0]), "😀".repeat(40000) + separator);
    assert.equal(new TextDecoder().decode(chunks[1]), "😀" + separator);
  });
}
