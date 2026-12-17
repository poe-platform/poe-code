import { expect, it } from "vitest";
import { encodeWav, decodePcm } from "@poe-code/audio-ast";
import { aiffAst, auAst, flacAst, mp3Ast, oggAst, wavAst } from "@poe-code/mp4-ast";
import { processAudio } from "./process.js";

const pcm = {
  sampleRate: 8000,
  channels: [Float64Array.from({ length: 800 }, (_, i) => Math.sin((i * Math.PI) / 10) / 4)]
};
const wav = encodeWav(pcm);
const doc = wavAst().parse(wav);

it.each([aiffAst(), auAst(), flacAst(), mp3Ast(), oggAst()])(
  "decodes $id for SoX effects",
  (format) => {
    const input = format.serialize(doc, { audioCodec: format.id === "ogg" ? "vorbis" : undefined });
    const result = processAudio([input], ["gain", "-6.020599913279624"], {}, { maxSamples: 10000 });
    const decoded = decodePcm(result.outputs[0]!);
    expect(decoded.sampleRate).toBe(8000);
    expect(decoded.channels).toHaveLength(1);
    expect(decoded.channels[0]!.length).toBeGreaterThanOrEqual(800);
    expect(Math.max(...decoded.channels[0]!)).toBeCloseTo(0.125, 1);
    expect(result.stderr).toBe("");
  }
);

it.each(["pcm_mulaw", "pcm_alaw", "adpcm_ima_wav", "adpcm_ms"])("decodes WAV %s", (audioCodec) => {
  const input = wavAst().serialize(doc, { audioCodec });
  const result = processAudio([input], ["reverse"], {}, { maxSamples: 10000 });
  expect(decodePcm(result.outputs[0]!).channels[0]!.length).toBeGreaterThanOrEqual(800);
});

it.each(["wav", "aiff", "au", "flac", "mp3", "ogg", "raw"])(
  "encodes %s and decodes it again",
  (type) => {
    const result = processAudio([wav], [], { type }, { maxSamples: 10000 });
    const roundTrip = processAudio([result.outputs[0]!], [], {}, { maxSamples: 10000 }, [
      { type, ...(type === "raw" ? { rate: 8000, channels: 1, bits: 16 } : {}) }
    ]);
    const decoded = decodePcm(roundTrip.outputs[0]!);
    expect(decoded.sampleRate).toBe(8000);
    expect(decoded.channels[0]!.length).toBeGreaterThanOrEqual(800);
    expect(Math.max(...decoded.channels[0]!)).toBeCloseTo(0.25, 1);
  }
);

it.each(["le", "be"] as const)("decodes and writes signed raw PCM %s", (endian) => {
  const raw =
    endian === "le" ? new Uint8Array([0, 0, 0, 32, 0, 192]) : new Uint8Array([0, 0, 32, 0, 192, 0]);
  const options = { type: "raw", rate: 8000, channels: 1, bits: 16, endian };
  const result = processAudio([raw], ["reverse"], options, { maxSamples: 100 }, [options]);
  expect([...result.outputs[0]!]).toEqual([...raw.slice(4), ...raw.slice(2, 4), ...raw.slice(0, 2)]);
});

it("rejects oversized decoded input and cumulative samples before effects", () => {
  const flac = flacAst().serialize(doc);
  expect(() => processAudio([flac], [], {}, { maxSamples: 799 })).toThrow(/sample limit/);
  expect(() => processAudio([flac, wav], [], {}, { maxSamples: 1599 })).toThrow(/sample limit/);
  expect(() => processAudio([flac], [], {}, { maxSamples: 1000, maxWorkSamples: 799 })).toThrow(
    /work limit/
  );
});
