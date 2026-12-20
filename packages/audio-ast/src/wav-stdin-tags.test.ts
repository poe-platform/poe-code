import { expect, it } from "vitest";
import { encodeId3, encodeWav, parseAudio, probeWavSource } from "./index.js";
import { join } from "./binary.js";
import { riffChunk, wavInfo } from "./wav.js";

for (const chunk of [wavInfo({ title: "after" }), riffChunk("id3 ", encodeId3({ title: "after" }))]) {
  it("retains leading WAV tags without reading trailing metadata payloads on a pipe", async () => {
    const wav = encodeWav({ sampleRate: 8000, channels: [new Float64Array(4)] }, { tags: { title: "before" } });
    const bytes = join([wav, chunk, riffChunk("data", new Uint8Array(8))]);
    new DataView(bytes.buffer).setUint32(4, bytes.length - 8, true);
    expect(parseAudio(bytes).tags).toEqual({ title: "after" });
    const options = { seekable: false };
    expect(parseAudio(bytes, options).tags).toEqual({ title: "before" });
    const source = { size: bytes.length, async read(offset: number, length: number) {
      expect(length).toBeLessThanOrEqual(16384);
      expect(offset < wav.length + 8 || offset >= wav.length + chunk.length).toBe(true);
      return bytes.subarray(offset, offset + length);
    } };
    const result = await probeWavSource(source, options);
    expect(result.tags).toEqual({ title: "before" });
    expect(result.streams[0]!.samples).toBe(8);
    const keys: string[] = [];
    await probeWavSource(source, { ...options, async onTag(span) { keys.push(span.key); } });
    expect(keys).toEqual(["title"]);
  });
}
