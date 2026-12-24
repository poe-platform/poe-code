import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem, mkdirFusePath, readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { createFfmpegCommand } from "../src/commands/ffmpeg/index.js";

// FFmpeg 7.0.2-static: two 8x8 YUV420P frames at 2 fps. Only the filename's
// clock is variable; both recorded runs produced these exact statistics.
const input = Buffer.from(Array.from({ length: 192 }, (_, i) => i % 96));
const statistics = "out=  0 st=  0 frame=     0 q= -0.0 f_size=     96 s_size=        0KiB time= 0.010 br=     1.5kbits/s avg_br=     0.0kbits/s type= ?\n"
  + "out=  0 st=  0 frame=     1 q= -0.0 f_size=     96 s_size=        0KiB time= 0.500 br=     1.5kbits/s avg_br=     1.5kbits/s type= ?\n";

for (const cwd of ["/", "/work"]) {
  test(`bundled ffmpeg writes default per-frame vstats in virtual cwd ${cwd}`, async t => {
    const fs = createMemoryFuseFileSystem();
    t.after(() => fs.destroy());
    if (cwd !== "/") await mkdirFusePath(fs, cwd);
    await writeFuseFile(fs, "/in", input);
    let stdout = "", stderr = "", reserved = 0, peak = 0, checks = 0;
    const context = {
      command: "ffmpeg",
      args: ["-y", "-f", "rawvideo", "-video_size", "8x8", "-pixel_format", "yuv420p",
        "-framerate", "2", "-i", "/in", "-vstats", "-f", "rawvideo", "/out"],
      fs, cwd, env: {}, signal: AbortSignal.timeout(10000),
      stdin: (async function* () {})(),
      stdout: { async write(bytes: Uint8Array) { stdout += new TextDecoder().decode(bytes); } },
      stderr: { async write(bytes: Uint8Array) { stderr += new TextDecoder().decode(bytes); } },
      checkBudget() { checks++; },
      memoryBudget: { reserve(bytes: number) {
        reserved += bytes;
        peak = Math.max(peak, reserved);
        return () => { reserved -= bytes; };
      } }
    };
    const result = await createFfmpegCommand().execute(context);
    assert.equal(result.exitCode, 0, stderr);
    assert.equal(stdout, "");
    assert.deepEqual(Buffer.from(await readFuseFile(fs, "/out")), input);
    assert.deepEqual(Buffer.from(await readFuseFile(fs, "/in")), input);
    const names = (await readFuseDirectory(fs, cwd)).map(entry => new TextDecoder().decode(entry.name));
    const reports = names.filter(name => name.startsWith("vstats_"));
    assert.equal(reports.length, 1, names.join(", "));
    assert.match(reports[0]!, /^vstats_[0-2]\d[0-5]\d[0-5]\d\.log$/);
    assert.equal(new TextDecoder().decode(await readFuseFile(fs, `${cwd}/${reports[0]}`)), statistics);
    assert.ok(checks > 0);
    assert.ok(peak > 0);
    assert.equal(reserved, 0);

    stderr = "";
    const limited = await createFfmpegCommand({ limits: { maxFileBytes: input.length } }).execute(context);
    assert.notEqual(limited.exitCode, 0);
    assert.match(stderr, /limit exceeded/);
    assert.equal(reserved, 0);

    const reason = new Error("cancel video statistics");
    await assert.rejects(async () => createFfmpegCommand().execute({ ...context, signal: AbortSignal.abort(reason) }),
      error => error === reason);
    assert.deepEqual(Buffer.from(await readFuseFile(fs, "/in")), input);
    assert.equal(reserved, 0);
  });
}
