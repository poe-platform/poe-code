import assert from "node:assert/strict";
import { it, vi } from "vitest";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { createCommandArguments } from "safe-bash-contracts/command";
import { createFfprobeCommand } from "./media.js";

it("refuses the filter listing before encoding or publishing when shared memory is denied", async () => {
  const fs = createMemoryFuseFileSystem();
  const command = createFfprobeCommand();
  const denied = new Error("listing memory denied");
  let reservations = 0, encodings = 0, writes = 0;
  const encode = TextEncoder.prototype.encode;
  const observe = function(this: TextEncoder, text?: string) {
    if (text?.startsWith("Filters:\n")) encodings++;
    return encode.call(this, text);
  };
  const spy = vi.spyOn(TextEncoder.prototype, "encode").mockImplementation(observe);
  try {
    await assert.rejects(async () => command.execute({
      command: "ffprobe", ...createCommandArguments(["-hide_banner", "-filters"]),
      fs, cwd: "/", env: {}, signal: new AbortController().signal,
      stdin: { [Symbol.asyncIterator]() { throw new Error("listing consumed stdin"); } },
      memoryBudget: { reserve(bytes) {
        assert.ok(bytes > 0);
        reservations++;
        throw denied;
      } },
      stdout: { async write() { writes++; } },
      stderr: { async write() { writes++; } }
    }), error => error === denied);
    assert.equal(reservations, 1);
    assert.equal(encodings, 0);
    assert.equal(writes, 0);
  } finally {
    spy.mockRestore();
    await fs.destroy();
  }
});

for (const outcome of ["success", "broken pipe", "cancel", "maxOutputBytes", "maxMemoryBytes"] as const) {
  it(`releases filter listing memory after ${outcome}`, async () => {
    const fs = createMemoryFuseFileSystem();
    const controller = new AbortController();
    const failure = Object.assign(new Error(outcome), { code: "EPIPE" });
    const limits = outcome === "maxOutputBytes" ? { maxOutputBytes: 1 }
      : outcome === "maxMemoryBytes" ? { maxMemoryBytes: 1 } : {};
    const command = createFfprobeCommand({ limits });
    let live = 0, reservations = 0, releases = 0, stdout = "", stderr = "";
    try {
      const execution = command.execute({
        command: "ffprobe", ...createCommandArguments(["-hide_banner", "-filters"]),
        fs, cwd: "/", env: {}, signal: controller.signal,
        stdin: { [Symbol.asyncIterator]() { throw new Error("listing consumed stdin"); } },
        memoryBudget: { reserve(bytes) {
          reservations++;
          live += bytes;
          if (outcome === "cancel") controller.abort(failure);
          return () => { releases++; live -= bytes; };
        } },
        stdout: { async write(bytes) {
          assert.ok(live >= bytes.byteLength);
          assert.equal(releases, 0);
          await Promise.resolve();
          assert.ok(live >= bytes.byteLength);
          assert.equal(releases, 0);
          if (outcome === "broken pipe") throw failure;
          stdout += new TextDecoder().decode(bytes);
        } },
        stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
      });
      if (outcome === "cancel" || outcome === "broken pipe") {
        await assert.rejects(async () => execution, error => error === failure);
        assert.equal(stdout, "");
        assert.equal(stderr, "");
      } else {
        const result = await execution;
        assert.equal(result.exitCode, outcome === "success" ? 0 : 1, stderr);
        if (outcome === "success") {
          assert.ok(stdout.startsWith("Filters:\n"));
          assert.ok(stdout.includes("scale"));
          assert.ok(stdout.includes("volume"));
          assert.equal(stderr, "");
        } else {
          assert.equal(stdout, "");
          assert.ok(stderr.includes(outcome), stderr);
        }
      }
      assert.equal(reservations, outcome === "maxMemoryBytes" ? 0 : 1);
      assert.equal(releases, reservations);
      assert.equal(live, 0);
    } finally {
      await fs.destroy();
    }
  });
}

for (const shared of [false, true]) {
  it(`enforces the local filter listing cap before encoding with shared budget=${shared}`, async () => {
    const fs = createMemoryFuseFileSystem();
    const command = createFfprobeCommand({ limits: { maxMemoryBytes: 1 } });
    let encodings = 0, reservations = 0, stdout = "", stderr = "";
    const encode = TextEncoder.prototype.encode;
    const observe = function(this: TextEncoder, text?: string) {
      if (text?.startsWith("Filters:\n")) encodings++;
      return encode.call(this, text);
    };
    const spy = vi.spyOn(TextEncoder.prototype, "encode").mockImplementation(observe);
    try {
      const result = await command.execute({
        command: "ffprobe", ...createCommandArguments(["-hide_banner", "-filters"]),
        fs, cwd: "/", env: {}, signal: new AbortController().signal,
        stdin: { [Symbol.asyncIterator]() { throw new Error("listing consumed stdin"); } },
        ...(shared ? { memoryBudget: { reserve() { reservations++; return () => {}; } } } : {}),
        stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
        stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
      });
      assert.equal(result.exitCode, 1, stderr);
      assert.equal(stdout, "");
      assert.ok(stderr.includes("maxMemoryBytes"), stderr);
      assert.equal(encodings, 0);
      assert.equal(reservations, 0);
    } finally {
      spy.mockRestore();
      await fs.destroy();
    }
  });
}
