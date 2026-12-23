import assert from "node:assert/strict";
import { it } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments } from "safe-bash-contracts/command";
import reference from "./hwaccel-reference.json" with { type: "json" };
import { createFfmpegCommand } from "./index.js";

for (const method of [undefined, "none", "auto", "unknown", "vulkan", "NONE", ""]) {
  it(`validates acceleration ${JSON.stringify(method)} against the portable software profile`, async t => {
    const fs = createMemoryFuseFileSystem();
    t.after(() => fs.destroy());
    const input = Buffer.from(reference.inputHex, "hex");
    const sentinel = new TextEncoder().encode("keep destination");
    await writeFuseFile(fs, "/in.raw", input);
    await writeFuseFile(fs, "/out.raw", sentinel);
    let stderr = "", reserved = 0, peak = 0, checks = 0;
    const context = {
      command: "ffmpeg", ...createCommandArguments(["-y", "-v", "warning",
        ...(method === undefined ? [] : ["-hwaccel", method]),
        "-f", "rawvideo", "-pixel_format", "rgba", "-video_size", "16x16", "-framerate", "4",
        "-i", "/in.raw", "-vf", "null", "-pix_fmt", "rgba", "-bitexact", "-f", "rawvideo", "/out.raw"]),
      fs, cwd: "/", env: {}, signal: new AbortController().signal,
      stdin: (async function* () {})(),
      stdout: { async write(bytes: Uint8Array) { assert.equal(bytes.length, 0); } },
      stderr: { async write(bytes: Uint8Array) { stderr += new TextDecoder().decode(bytes); } },
      checkBudget() { checks++; },
      memoryBudget: { reserve(bytes: number) {
        reserved += bytes;
        peak = Math.max(peak, reserved);
        return () => { reserved -= bytes; };
      } }
    };
    const limits = { maxMemoryBytes: 8388608, maxCpuMs: 2000 };
    const command = createFfmpegCommand({ limits });
    const result = await command.execute(context);
    if (method === undefined || method === "none" || method === "auto" || method === "vulkan") {
      assert.equal(result.exitCode, 0, stderr);
      assert.equal(stderr, "");
      assert.deepEqual(await readFuseFile(fs, "/out.raw"), new Uint8Array(input));
      assert.ok(peak > 0);
    } else {
      assert.equal(result.exitCode, reference.unknownExitCode, stderr);
      assert.equal(stderr, `ffmpeg: Unrecognized hwaccel: ${method}.\nffmpeg: Supported hwaccels:\n`);
      assert.deepEqual(await readFuseFile(fs, "/out.raw"), sentinel);
      const absent = await command.execute({ ...context,
        ...createCommandArguments(context.args.map(arg => arg === "/out.raw" ? "/absent.raw" : arg))
      });
      assert.equal(absent.exitCode, reference.unknownExitCode);
      await assert.rejects(readFuseFile(fs, "/absent.raw"), { code: "ENOENT" });
    }
    assert.ok(checks > 0);
    assert.equal(reserved, 0);
    assert.deepEqual(await readFuseFile(fs, "/in.raw"), new Uint8Array(input));

    if (method !== "auto") return;
    await writeFuseFile(fs, "/out.raw", sentinel);
    for (const limit of ["maxInputBytes", "maxMemoryBytes", "maxOutputBytes"] as const) {
      stderr = "";
      const limited = await createFfmpegCommand({ limits: { ...limits, [limit]: 1 } }).execute(context);
      assert.notEqual(limited.exitCode, 0);
      assert.ok(stderr.includes(limit === "maxInputBytes" ? "EFBIG" : limit), stderr);
      assert.deepEqual(await readFuseFile(fs, "/out.raw"), sentinel);
      assert.equal(reserved, 0);
    }
    const reason = new Error("stop automatic decoding");
    for (const guard of [{ signal: AbortSignal.abort(reason) }, { checkBudget() { throw reason; } },
      { memoryBudget: { reserve() { throw reason; } } }]) {
      await assert.rejects(async () => command.execute({ ...context, ...guard }), error => error === reason);
      assert.deepEqual(await readFuseFile(fs, "/out.raw"), sentinel);
      assert.equal(reserved, 0);
    }
  });
}
