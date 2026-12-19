import { MediaBudgetTracker, type MediaAstPlugin } from "../types.js";
import { encodeG726 } from "./au-g726.js";

export function g726Ast(): MediaAstPlugin {
  return {
    id: "g726", formatName: "g726", formatLongName: "raw big-endian G.726",
    extensions: ["g726"], mimeTypes: [],
    canDemux: false, canMux: true,
    supportedVideoCodecs: [], supportedAudioCodecs: ["g726"],
    detect: () => false,
    parse() { throw new Error("Raw G.726 input is not supported"); },
    probe() { throw new Error("Raw G.726 input is not supported"); },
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
