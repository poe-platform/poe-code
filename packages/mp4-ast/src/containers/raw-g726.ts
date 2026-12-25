import { MediaBudgetTracker, type MediaAstPlugin, type MediaDocument, type MediaSample, type ParseMediaOptions } from "../types.js";
import { buildProbeResultFromDoc } from "../mp4.js";
import { decodeG726, encodeG726 } from "./au-g726.js";

function parseG726(bytes: Uint8Array, options: ParseMediaOptions = {}): MediaDocument {
  const budget = options.budget ?? new MediaBudgetTracker(options.limits);
  budget.checkCpu();
  budget.checkInputBytes(bytes.length);
  if (options.sampleRate !== undefined && options.sampleRate !== 8000) throw new Error("Raw G.726 requires an 8000 Hz sample rate");
  if (options.channels !== undefined && options.channels !== 1) throw new Error("Raw G.726 requires mono audio");
  budget.checkStreams(1);
  budget.checkDuration(bytes.length / 4000);
  const count = Math.ceil(bytes.length / 1020);
  budget.checkSamples(count);
  budget.allocateMemory(count * 128);
  const samples: MediaSample[] = [];
  // FFmpeg's raw G.726 demuxer reads 1020 bytes and uses a 90 kHz clock.
  for (let offset = 0; offset < bytes.length; offset += 1020) {
    budget.checkCpu();
    const data = bytes.subarray(offset, offset + 1020);
    samples.push({ data, size: data.length, offset, pts: offset * 22.5, dts: offset * 22.5,
      cts: 0, duration: Math.floor(data.length * 22.5), isKeyframe: true, sampleDescriptionIndex: 1 });
  }
  const duration = Math.round(bytes.length * 22.5);
  return {
    containerFormat: "g726", timescale: 90000, duration, durationSeconds: duration / 90000,
    metadata: {}, byteLength: bytes.length,
    tracks: [{
      id: 1, type: "audio", handlerType: "soun", timescale: 90000, duration, language: "und", enabled: true,
      disposition: { default: 0 }, declaredSampleCount: 0,
      codecDescriptions: [{ formatFourCC: "\0\0\0\0", codecName: "adpcm_g726", sampleRate: 8000, channels: 1, bitsPerSample: 4 }],
      samples,
      ...(options.decodeAudio === false ? {} : { decodedAudio: {
        sampleRate: 8000, channels: 1, channelData: [decodeG726(bytes, 4, budget, false)]
      } })
    }]
  };
}

export function g726Ast(): MediaAstPlugin {
  return {
    id: "g726", formatName: "g726", formatLongName: "raw big-endian G.726",
    extensions: ["g726"], mimeTypes: [],
    canDemux: true, canMux: true,
    supportedVideoCodecs: [], supportedAudioCodecs: ["g726"],
    detect: () => false,
    parse: parseG726,
    probe(bytes, options = {}) {
      const budget = options.budget ?? new MediaBudgetTracker(options.limits);
      const doc = parseG726(bytes, { ...options, budget, decodeAudio: options.decodeAudio ?? options.showFrames === true });
      const result = buildProbeResultFromDoc(doc, bytes.length, options.filename, {
        ...options, budget, formatName: "g726", formatLongName: 'raw big-endian G.726 ("left aligned")'
      });
      const duration = options.seekable === false || bytes.length === 0 ? undefined : doc.durationSeconds.toFixed(6);
      return { ...result,
        packetData: result.packets && new Map(doc.tracks[0]!.samples.map(sample => [`${sample.offset}:${sample.size}`, sample.data])),
        streams: result.streams.map(stream => ({ ...stream,
          id: undefined, tags: undefined, start_pts: undefined, start_time: undefined,
          duration_ts: duration === undefined ? undefined : doc.duration, duration,
          codec_long_name: "G.726 ADPCM", sample_fmt: "s16",
          bits_per_sample: 0, initial_padding: 0, bit_rate: "32000"
        })),
        format: { ...result.format, start_time: undefined, duration, probe_score: 0,
          size: options.seekable === false ? undefined : String(bytes.length),
          bit_rate: duration === undefined ? "32000" : String(Math.trunc(bytes.length * 8000000 / Math.round(Number(duration) * 1000000)))
        },
        packets: result.packets?.map(packet => ({ ...packet, flags: Number(packet.size) < 1020 ? "K_C" : "K__" }))
      };
    },
    serialize(doc, options = {}) {
      const budget = options.budget ?? new MediaBudgetTracker(options.limits);
      budget.checkCpu();
      const track = doc.tracks[0];
      if (doc.tracks.length !== 1 || track?.type !== "audio") {
        throw new Error("Raw G.726 output requires exactly one audio stream");
      }
      if (options.audioCodec === "copy") {
        if (!track.codecDescriptions.length || track.codecDescriptions.some(codec =>
          codec.codecName !== "adpcm_g726" || codec.bitsPerSample !== 4 || codec.channels !== 1 || codec.sampleRate !== 8000
        )) throw new Error("Raw G.726 copy requires 32 kb/s mono G.726 packets at 8000 Hz");
        let size = 0;
        for (const sample of track.samples) {
          budget.checkCpu();
          size += sample.data.length;
        }
        budget.checkOutputBytes(size);
        budget.allocateMemory(size);
        const output = new Uint8Array(size);
        let offset = 0;
        for (const sample of track.samples) {
          budget.checkCpu();
          output.set(sample.data, offset);
          offset += sample.data.length;
        }
        return output;
      }
      if (options.audioCodec !== undefined && options.audioCodec !== "g726") {
        throw new Error(`Unsupported raw G.726 audio codec '${options.audioCodec}'`);
      }
      if (options.audioBitrate !== undefined && options.audioBitrate !== 32000) {
        throw new Error("Raw G.726 encoding requires a bitrate of 32000");
      }
      const audio = track.decodedAudio;
      if (!audio) throw new Error("Raw G.726 encoding requires decoded PCM audio");
      if (audio.channels !== 1 || audio.channelData.length !== 1) throw new Error("G.726 requires mono audio");
      if (audio.sampleRate !== 8000) throw new Error("G.726 requires an 8000 Hz sample rate");
      budget.checkOutputBytes(Math.ceil(audio.channelData[0]!.length / 2));
      return encodeG726(audio.channelData[0]!, 4, budget);
    }
  };
}
