import { pngPixelFormat } from "./png-pixel-format.js";
import { decodeImage, readImageMetadata } from "@poe-code/image-ast/portable";
import { buildProbeResultFromDoc, concatMp4, sliceMp4 } from "../mp4.js";
import type { MediaAstPlugin, MediaTrack } from "../types.js";

export function icoAst(): MediaAstPlugin {
  return {
    id: "ico", formatName: "ico", formatLongName: "Microsoft Windows ICO",
    extensions: ["ico", "cur"], mimeTypes: ["image/x-icon", "image/vnd.microsoft.icon"],
    canDemux: true, canMux: false, supportedVideoCodecs: ["png", "bmp"], supportedAudioCodecs: [],
    detect(bytes) {
      return bytes.length >= 6 && bytes[0] === 0 && bytes[1] === 0 &&
        (bytes[2] === 1 || bytes[2] === 2) && bytes[3] === 0;
    },
    parse(bytes, options) {
      const metadata = readImageMetadata(bytes), budget = options?.budget;
      const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
      budget?.checkStreams(metadata.pages ?? 1);
      budget?.checkSamples(1);
      budget?.checkDuration(0.04);
      const tracks: MediaTrack[] = [];
      for (let page = 0; page < (metadata.pages ?? 1); page++) {
        budget?.checkCpu();
        const { width, height } = readImageMetadata(bytes, { page });
        budget?.recordFrame(width, height);
        budget?.allocateMemory(width * height * 4);
        const image = decodeImage(bytes, { page });
        const entry = 6 + page * 16, offset = view.getUint32(entry + 12, true);
        let packet = bytes.subarray(offset, offset + view.getUint32(entry + 8, true));
        const codecName = packet[0] === 137 ? "png" : "bmp";
        const pixFmt = codecName === "png" ? pngPixelFormat(packet) ?? "rgba"
          : view.getUint16(offset + 14, true) === 32 ? "bgra" : "rgba";
        if (codecName === "bmp") {
          budget?.allocateMemory(14 + packet.length);
          const bitmap = new Uint8Array(14 + packet.length);
          const header = new DataView(bitmap.buffer);
          bitmap.set(packet, 14);
          header.setUint16(0, 0x4d42, true);
          header.setUint32(2, bitmap.length, true);
          const bits = header.getUint16(28, true);
          let colors = header.getUint32(46, true) || bytes[entry + 2]!;
          if (bits <= 8 && colors === 0) {
            colors = 1 << bits;
            header.setUint32(46, colors, true);
          }
          header.setUint32(10, 54 + colors * 4, true);
          header.setInt32(22, header.getInt32(22, true) / 2, true);
          packet = bitmap;
        }
        tracks.push({ id: page + 1, type: "video", handlerType: "vide", timescale: 25, duration: 1,
          language: "und", enabled: true, width, height,
          codecDescriptions: [{ formatFourCC: codecName.padEnd(4, " "), codecName, width, height, pixFmt }],
          samples: [{ data: packet, dts: 0, pts: 0, cts: 0, duration: 1, size: packet.length,
            offset: codecName === "png" ? offset : -1,
            isKeyframe: true, sampleDescriptionIndex: 1 }],
          decodedVideoFrames: [{ width, height, data: image.data, ptsSeconds: 0, durationSeconds: 0.04, keyframe: true }]
        });
      }
      return { containerFormat: "ico", timescale: 25, duration: 1, durationSeconds: 0.04,
        tracks, metadata: {}, byteLength: bytes.length };
    },
    serialize() { throw new Error("ICO output is not supported"); },
    probe(bytes, options) {
      const doc = this.parse(bytes, options);
      const probe = buildProbeResultFromDoc(doc, bytes.length, options?.filename ?? "input.ico", {
        ...options, formatName: "ico", formatLongName: "Microsoft Windows ICO"
      });
      return { ...probe,
        // The internal still-image decode clock is not an ICO frame timestamp.
        frames: probe.frames?.map(({
          pts: _pts, pts_time: _ptsTime, pkt_dts: _dts, pkt_dts_time: _dtsTime,
          best_effort_timestamp: _bestPts, best_effort_timestamp_time: _bestPtsTime,
          pkt_duration: _duration, pkt_duration_time: _durationTime, ...frame
        }) => frame),
        // ICO demuxing supplies stream identity and keyframes, but no packet clock.
        packets: probe.packets?.map(({ codec_type, stream_index, size, pos, flags }) =>
          ({ codec_type, stream_index, size, pos, flags })),
        packetData: probe.packets && new Map(probe.packets.map(packet =>
        [`${packet.stream_index}:${packet.pos}:${packet.size}`, doc.tracks[packet.stream_index]!.samples[0]!.data])) };
    },
    concat: concatMp4,
    slice: sliceMp4
  };
}
