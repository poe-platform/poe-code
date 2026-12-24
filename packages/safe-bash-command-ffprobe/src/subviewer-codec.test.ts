import { expect, it } from "vitest";
import { createMemoryFuseFileSystem, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments } from "safe-bash-contracts/command";
import { createFfprobeCommand, evalSyncFfprobe } from "./media.js";

const input = "[INFORMATION]\n[TITLE]Fixture\n[END INFORMATION]\n[SUBTITLE]\n00:00:01.24,00:00:02.80\nFirst line[br]continuation\n\n00:00:03.40,00:00:05.00\nLast & final\n";
// FFmpeg's SubViewer demuxer selects AV_CODEC_ID_SUBVIEWER, independently of
// the shared subtitle text representation used for WebVTT conversion.
const expected = {
  streams: [{ codec_name: "subviewer", codec_type: "subtitle", time_base: "1/1000" }],
  format: { format_name: "subviewer" },
  packets: [{ pts: 1240, duration: 1560 }, { pts: 3400, duration: 1600 }]
};

for (const forced of [false, true]) {
  for (const stdin of [false, true]) {
    for (const bom of [false, true]) {
      it(`preserves the SubViewer codec, forced=${forced}, stdin=${stdin}, BOM=${bom}`, async () => {
        const bytes = new TextEncoder().encode((bom ? "\uFEFF" : "") + input);
        const fs = createMemoryFuseFileSystem();
        try {
          if (!stdin) await writeFuseFile(fs, "/input", bytes);
          const args = ["-v", "error", ...(forced ? ["-f", "subviewer"] : []),
            "-show_entries", "stream=codec_name,codec_type,time_base:format=format_name:packet=pts,duration",
            "-show_packets", "-of", "json", stdin ? "pipe:0" : "/input"];
          let stdout = "", stderr = "";
          const result = await createFfprobeCommand({ limits: {
            maxInputBytes: 1024, maxOutputBytes: 4096, maxCpuMs: 1000
          } }).execute({
            command: "ffprobe", ...createCommandArguments(args), cwd: "/", env: {}, fs,
            signal: new AbortController().signal,
            stdin: { async *[Symbol.asyncIterator]() {
              if (stdin) for (let offset = 0; offset < bytes.length; offset += 3) yield bytes.subarray(offset, offset + 3);
            } },
            stdout: { async write(chunk) { stdout += new TextDecoder().decode(chunk); } },
            stderr: { async write(chunk) { stderr += new TextDecoder().decode(chunk); } }
          });
          expect(result.exitCode, stderr).toBe(0);
          expect(stderr).toBe("");
          expect(JSON.parse(stdout)).toMatchObject(expected);
          expect(JSON.parse(evalSyncFfprobe(stdin ? bytes : undefined, args, () => bytes)!)).toMatchObject(expected);
        } finally { await fs.destroy(); }
      });
    }
  }
}
