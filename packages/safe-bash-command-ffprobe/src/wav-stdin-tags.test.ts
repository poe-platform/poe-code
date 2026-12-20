import { expect, it } from "vitest";
import { encodeId3, encodeWav } from "@poe-code/audio-ast";
import { createMemoryFuseFileSystem, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments } from "safe-bash-contracts/command";
import { createFfprobeCommand, evalSyncFfprobe } from "./media.js";

// Recorded FFprobe 7.0.2: nonseekable WAV discovery stops at the first data chunk.
for (const kind of ["LIST", "id3 ", "ID3 "]) {
  for (const before of [false, true]) {
    const wav = Buffer.from(encodeWav({ sampleRate: 8000, channels: [new Float64Array(100)] }));
    const payload = kind === "LIST"
      ? Buffer.from("494e464f494e414d070000004e61746976650000", "hex")
      : encodeId3({ title: "Native" }, [], [], 4);
    const chunk = Buffer.alloc(8 + payload.length + payload.length % 2);
    chunk.write(kind); chunk.writeUInt32LE(payload.length, 4); chunk.set(payload, 8);
    const bytes = before
      ? Buffer.concat([wav.subarray(0, 36), chunk, wav.subarray(36)])
      : Buffer.concat([wav, chunk]);
    bytes.writeUInt32LE(bytes.length - 8, 4);
    for (const target of ["/input.wav", "pipe:0"]) for (const explicit of [false, true]) {
      it(`reads ${before ? "leading" : "trailing"} ${kind} tags from ${target}, explicit=${explicit}`, async () => {
        const file = target === "/input.wav";
        const args = ["-v", "error", ...(explicit ? ["-f", "wav"] : []), "-show_entries", "format_tags", "-of", "json", target];
        const expected = { format: file || before ? { tags: { title: "Native" } } : {} };
        const fs = createMemoryFuseFileSystem();
        if (file) await writeFuseFile(fs, target, bytes);
        let stdout = "", stderr = "";
        const result = await createFfprobeCommand({ limits: { maxInputBytes: bytes.length, maxMemoryBytes: 8 * 1024 * 1024 } }).execute({
          command: "ffprobe", ...createCommandArguments(args), cwd: "/", env: {}, fs,
          signal: new AbortController().signal,
          stdin: { async *[Symbol.asyncIterator]() {
            if (!file) for (let offset = 0; offset < bytes.length; offset += 7) yield bytes.subarray(offset, offset + 7);
          } },
          stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
          stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
        });
        expect(result.exitCode, stderr).toBe(0);
        expect(JSON.parse(stdout)).toEqual(expected);
        expect(JSON.parse(evalSyncFfprobe(file ? undefined : bytes, args, () => bytes)!)).toEqual(expected);
      });
    }
  }
}
