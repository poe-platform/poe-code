import { expect, it, vi } from "vitest";
import { createMemoryFuseFileSystem, writeFuseFile } from "@poe-code/safe-fs/core";
import { MediaBudgetTracker, type MediaProbePacket } from "@poe-code/mp4-ast";
import { createCommandArguments, type CommandContext } from "safe-bash-contracts/command";
import { createFfprobeCommand } from "./media.js";
import { parseReadIntervals, readPacketIntervals } from "./read-intervals.js";

function audio(format: string, packets: number): Buffer {
  const samples = packets * (format === "ircam" ? 320 : 512);
  const bytes = Buffer.alloc((format === "wav" ? 44 : 1024) + samples * 2);
  if (format === "wav") {
    bytes.write("RIFF"); bytes.writeUInt32LE(bytes.length - 8, 4);
    bytes.write("WAVEfmt ", 8); bytes.writeUInt32LE(16, 16);
    bytes.writeUInt16LE(1, 20); bytes.writeUInt16LE(1, 22);
    bytes.writeUInt32LE(8000, 24); bytes.writeUInt32LE(16000, 28);
    bytes.writeUInt16LE(2, 32); bytes.writeUInt16LE(16, 34);
    bytes.write("data", 36); bytes.writeUInt32LE(samples * 2, 40);
  } else if (format === "ircam") {
    Buffer.from("64a30100", "hex").copy(bytes);
    bytes.writeFloatLE(8000, 4); bytes.writeUInt32LE(1, 8); bytes.writeUInt32LE(2, 12);
  } else {
    bytes.fill(32, 0, 1024);
    bytes.write(`NIST_1A\n   1024\nchannel_count -i 1\nsample_rate -i 8000\nsample_count -i ${samples}\nsample_n_bytes -i 2\nsample_byte_format -s2 01\nsample_coding -s3 pcm\nend_head\n`);
  }
  return bytes;
}

// FFprobe 7.0.2 reference: every 0%+#1 interval repeats exactly { pts: 0 }.
// Count stored descriptor processing, independently of filesystem or wall time.
for (const format of ["wav", "ircam", "nistsphere"]) {
  it(`scales repeated ${format} seeks with packets plus intervals`, async () => {
    const fs = createMemoryFuseFileSystem();
    try {
      for (const packets of [8, 16, 32]) {
        const bytes = audio(format, packets);
        await writeFuseFile(fs, "/in", bytes);
        for (const repeats of [1, 4, 8, 16]) {
          let stdout = "", stderr = "", descriptors = 0;
          const parse = JSON.parse;
          const spy = vi.spyOn(JSON, "parse").mockImplementation((...args) => {
            const value = parse(...args);
            if (value?.stream_index !== undefined && (value.codec_type === "audio" || value.media_type === "audio")) descriptors++;
            return value;
          });
          try {
            const result = await createFfprobeCommand({ limits: {
              maxMemoryBytes: 8388608, maxInputBytes: bytes.length, maxOutputBytes: 8192, maxCpuMs: 1000
            } }).execute({
              command: "ffprobe", ...createCommandArguments(["-v", "error", "-f", format,
                "-read_intervals", Array(repeats).fill("0%+#1").join(","),
                "-show_entries", "packet=pts", "-of", "json", "/in"]),
              cwd: "/", env: {}, fs, signal: new AbortController().signal,
              stdin: (async function* () {})(),
              stdout: { async write(chunk) { stdout += new TextDecoder().decode(chunk); } },
              stderr: { async write(chunk) { stderr += new TextDecoder().decode(chunk); } }
            });
            expect(result.exitCode, stderr).toBe(0);
          } finally { spy.mockRestore(); }
          expect(JSON.parse(stdout)).toEqual({ packets: Array.from({ length: repeats }, () => ({ pts: 0 })) });
          expect(descriptors, `${packets} packets, ${repeats} intervals`).toBeLessThanOrEqual(2 * packets + 8 * repeats + 4);
        }
      }
    } finally { await fs.destroy(); }
  });
}

it("replays one-shot nonmonotonic packets and checks cancellation after cached seeks", async () => {
  const fs = createMemoryFuseFileSystem();
  const controller = new AbortController();
  const closes: (() => Promise<void>)[] = [];
  const context: CommandContext = {
    command: "ffprobe", ...createCommandArguments([]), cwd: "/", env: {}, fs,
    signal: controller.signal, stdin: (async function* () {})(),
    stdout: { async write() {} }, stderr: { async write() {} }
  };
  const packets = (async function* (): AsyncGenerator<MediaProbePacket> {
    for (const [position, pts] of [0, 3, 1, 4, 2].entries()) yield {
      codec_type: "audio", stream_index: 0, pts, dts: position,
      pts_time: String(pts), dts_time: String(position), pos: String(position), size: "1", flags: "K_"
    };
  })();
  try {
    const selected = await readPacketIntervals(packets,
      parseReadIntervals("1.5%+#1,1.5%+#1,2.5%+#1,2.5%+#1,0%+#1,0%+#1"),
      context, new MediaBudgetTracker(), close => closes.push(close), undefined);
    expect(selected.counts.get(0)).toBe(6);
    for (let replay = 0; replay < 2; replay++) {
      const times = [];
      for await (const packet of selected.packets) times.push(packet.pts);
      expect(times).toEqual([1, 1, 2, 2, 0, 0]);
    }
    const iterator = selected.packets[Symbol.asyncIterator]();
    expect((await iterator.next()).value?.pts).toBe(1);
    controller.abort(new Error("cancel cached seek"));
    await expect(iterator.next()).rejects.toThrow("cancel cached seek");
  } finally {
    for (const close of closes) await close();
    await fs.destroy();
  }
});
