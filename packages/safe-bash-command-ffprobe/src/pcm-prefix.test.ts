import { expect, it, onTestFinished, vi } from "vitest";
import { encodeWav } from "@poe-code/audio-ast";
import { createMemoryFuseFileSystem, readFuseDirectory, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments } from "safe-bash-contracts/command";
import { createFfprobeCommand } from "./media.js";

function audio(format: string, packets: number): Uint8Array {
  const samples = packets * (format === "ircam" ? 320 : 512);
  if (format === "wav") return encodeWav({ sampleRate: 8000, channels: [new Float64Array(samples)] });
  const bytes = Buffer.alloc(1024 + samples * 2);
  if (format === "ircam") {
    bytes.set([0x64, 0xa3, 1, 0]);
    bytes.writeFloatLE(8000, 4);
    bytes.writeUInt32LE(1, 8);
    bytes.writeUInt32LE(2, 12);
  } else {
    bytes.write(`NIST_1A\n   1024\nchannel_count -i 1\nsample_rate -i 8000\nsample_count -i ${samples}\nsample_n_bytes -i 2\nsample_byte_format -s2 01\nsample_coding -s3 pcm\nend_head\n`.padEnd(1024, " "));
  }
  return bytes;
}

// FFprobe 7.0.2: a forward one-packet prefix emits exactly one record at PTS 0.
for (const format of ["wav", "ircam", "nistsphere"]) for (const section of ["packet", "frame"]) {
  for (const packets of [8, 32]) for (const count of [0, 1, 3, 40]) {
    it(`bounds ${format} ${section} prefix of ${count} from ${packets} packets`, async () => {
      const bytes = audio(format, packets);
      const fs = createMemoryFuseFileSystem();
      onTestFinished(() => fs.destroy());
      await writeFuseFile(fs, "/in", bytes);
      let stdout = "", stderr = "", packetDescriptors = 0, frameDescriptors = 0;
      const stringify = JSON.stringify;
      const serializer = vi.spyOn(JSON, "stringify").mockImplementation((value, ...args) => {
        if (value?.stream_index === 0) {
          if (value.codec_type === "audio") packetDescriptors++;
          if (value.media_type === "audio") frameDescriptors++;
        }
        return stringify(value, ...args);
      });
      try {
        const result = await createFfprobeCommand({ limits: {
          maxInputBytes: bytes.length, maxOutputBytes: 8192, maxMemoryBytes: 8388608, maxCpuMs: 1000
        } }).execute({
          command: "ffprobe", ...createCommandArguments(["-v", "error", "-read_intervals", `%+#${count}`,
            "-show_entries", `${section}=pts`, "-of", "json", "/in"]),
          cwd: "/", env: {}, fs, signal: new AbortController().signal, stdin: (async function* () {})(),
          stdout: { async write(chunk) { stdout += new TextDecoder().decode(chunk); } },
          stderr: { async write(chunk) { stderr += new TextDecoder().decode(chunk); } }
        });
        expect(result.exitCode, stderr).toBe(0);
      } finally { serializer.mockRestore(); }
      const selected = Math.min(count, packets);
      expect(JSON.parse(stdout)).toEqual({ [`${section}s`]: Array.from({ length: selected }, (_, index) => ({
        pts: index * (format === "ircam" ? 320 : 512)
      })) });
      expect(packetDescriptors).toBeLessThanOrEqual(selected + 1);
      expect(frameDescriptors).toBeLessThanOrEqual(section === "frame" ? selected * 2 + 1 : 0);
    });
  }
}

for (const failure of ["header", "input", "output", "cancel"]) {
  it(`preserves ${failure} checks for a PCM prefix and cleans up before delivery`, async () => {
    const bytes = audio("wav", 8);
    if (failure === "header") bytes.set(new TextEncoder().encode("JUNK"), 12);
    const fs = createMemoryFuseFileSystem();
    onTestFinished(() => fs.destroy());
    await writeFuseFile(fs, "/in", bytes);
    const controller = new AbortController();
    const cancelled = new Error("cancel PCM prefix staging");
    let stdout = "", stderr = "";
    const stringify = JSON.stringify;
    const serializer = vi.spyOn(JSON, "stringify").mockImplementation((value, ...args) => {
      if (failure === "cancel" && value?.codec_type === "audio") controller.abort(cancelled);
      return stringify(value, ...args);
    });
    try {
      const execution = createFfprobeCommand({ limits: {
        maxInputBytes: failure === "input" ? 1 : bytes.length,
        maxOutputBytes: failure === "output" ? 1 : 8192
      } }).execute({
        command: "ffprobe", ...createCommandArguments(["-v", "error", "-read_intervals", "%+#1",
          "-show_entries", "frame=pts", "-of", "json", "/in"]),
        cwd: "/", env: {}, fs, signal: controller.signal, stdin: (async function* () {})(),
        stdout: { async write(chunk) { stdout += new TextDecoder().decode(chunk); } },
        stderr: { async write(chunk) { stderr += new TextDecoder().decode(chunk); } }
      });
      if (failure === "cancel") await expect(execution).rejects.toBe(cancelled);
      else {
        expect((await execution).exitCode).toBe(1);
        expect(stderr).not.toBe("");
      }
    } finally { serializer.mockRestore(); }
    expect(stdout).toBe("");
    expect((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name))).toEqual(["in"]);
  });
}
