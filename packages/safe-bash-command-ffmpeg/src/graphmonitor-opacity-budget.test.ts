import assert from "node:assert/strict";
import { it } from "node:test";
import { Volume } from "memfs";
import { bindFileOutputBudget } from "safe-bash-contracts/filesystem-output-budget";
import { createFfmpegCommand } from "./index.js";
import { executeWithVolume } from "./test-filesystem.test.js";

const frameBytes = 416 * 32 * 4;
for (const target of ["/out", "pipe:1"]) {
  for (const limit of ["media", "shell", "cancel", "frames"]) {
    it(`accounts for streamed monitor ${target} output and ${limit}`, async () => {
      const volume = Volume.fromJSON({ "/in": Buffer.alloc(4 * 16 * 16) });
      const controller = new AbortController();
      const stopped = new Error("stop monitor output");
      const registerCleanup = () => {};
      let written = 0;
      let stderr = "";
      const sinkBudget = (sink: { write(bytes: Uint8Array): Promise<void> }) => ({
        async write(bytes: Uint8Array) {
          if (limit === "shell" && written + bytes.length > frameBytes) throw stopped;
          await sink.write(bytes); written += bytes.length;
          if (limit === "cancel" && written >= frameBytes) controller.abort(stopped);
        }
      });
      bindFileOutputBudget({ registerCleanup }, sinkBudget, async (bytes, write) => {
        if (limit === "shell" && written + bytes.length > frameBytes) throw stopped;
        const count = await write(); written += count;
        if (limit === "cancel" && written >= frameBytes) controller.abort(stopped);
        return count;
      });
      const run = executeWithVolume(createFfmpegCommand({
        limits: limit === "media" ? { maxOutputBytes: frameBytes } : {}
      }), {
        args: ["-f", "rawvideo", "-pixel_format", "gray", "-video_size", "16x16", "-framerate", "4", "-i", "/in",
          "-vf", "graphmonitor=s=416x32:o=0.5:m=full:f=none:r=4", ...(limit === "frames" ? ["-frames:v", "1"] : []),
          "-pix_fmt", "rgba", "-f", "rawvideo", target],
        cwd: "/", env: {}, signal: controller.signal, registerCleanup,
        stdin: (async function* () {})(), stdout: sinkBudget({ async write() {} }),
        stderr: { async write(bytes: Uint8Array) { stderr += new TextDecoder().decode(bytes); } }
      } as never, volume);
      if (limit === "cancel") await assert.rejects(run, error => error === stopped);
      else {
        const result = await run;
        if (limit === "frames") assert.equal(result.exitCode, 0, stderr);
        else { assert.notEqual(result.exitCode, 0); assert.ok(stderr.includes(limit === "media" ? "maxOutputBytes" : "stop monitor output"), stderr); }
      }
      assert.equal(written, frameBytes);
      if (target === "/out") assert.equal((volume.readFileSync(target) as Buffer).length, frameBytes);
    });
  }
}
