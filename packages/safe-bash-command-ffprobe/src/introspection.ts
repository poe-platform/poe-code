import type { MediaAstPlugin } from "@poe-code/mp4-ast";
import { codecCapabilities } from "./codec-capabilities.js";
import { mediaFilters } from "./filters.js";

export function formatIntrospectionOutput(
  flag: string,
  plugins: readonly MediaAstPlugin[],
  command: "ffmpeg" | "ffprobe" = "ffmpeg"
): string {
  if (flag === "-version" || flag === "--version") {
    const astIds = plugins.map((p) => p.id).join(", ");
    return [
      `${command} version 7.1-safe-bash Copyright (c) 2000-2025 the FFmpeg developers`,
      `  built with @poe-code/mp4-ast (registered ASTs: ${astIds || "none"})`,
      "  libavutil      59. 39.100 / 59. 39.100",
      "  libavcodec     61. 19.100 / 61. 19.100",
      "  libavformat    61.  7.100 / 61.  7.100",
      "  libavfilter    10.  4.100 / 10.  4.100",
      ""
    ].join("\n");
  }

  if (flag === "-formats" || flag === "-demuxers" || flag === "-muxers") {
    const lines = [
      "File formats:",
      " D. = Demuxing supported",
      " .E = Muxing supported",
      " --"
    ];
    for (const p of plugins) {
      if (flag === "-demuxers" && !p.canDemux) continue;
      if (flag === "-muxers" && !p.canMux) continue;
      const d = p.canDemux ? "D" : " ";
      const e = p.canMux ? "E" : " ";
      lines.push(` ${d}${e} ${p.formatName.padEnd(20, " ")} ${p.formatLongName}`);
    }
    lines.push("");
    return lines.join("\n");
  }

  if (flag === "-codecs" || flag === "-decoders" || flag === "-encoders") {
    const codecs = new Map<string, { type: string; decode: boolean; encode: boolean }>();
    for (const plugin of plugins) {
      for (const [type, names] of [["V", plugin.supportedVideoCodecs], ["A", plugin.supportedAudioCodecs],
        ["S", plugin.supportedSubtitleCodecs ?? []]] as const) {
        for (const name of names) {
          const previous = codecs.get(name);
          const capability = codecCapabilities.get(name);
          codecs.set(name, { type,
            decode: previous?.decode === true || plugin.canDemux && !!capability?.decoders.length,
            encode: previous?.encode === true || plugin.canMux && !!capability?.encoders.length });
        }
      }
    }
    const lines = flag === "-codecs" ? [
      "Codecs:", " D..... = Decoding supported", " .E.... = Encoding supported",
      " ..V... = Video codec", " ..A... = Audio codec", " ..S... = Subtitle codec",
      " ...I.. = Intra frame-only codec", " ....L. = Lossy compression", " .....S = Lossless compression", " ------"
    ] : [flag === "-encoders" ? "Encoders:" : "Decoders:",
      " V..... = Video", " A..... = Audio", " S..... = Subtitle", " ------"];
    for (const [name, { type, decode, encode }] of [...codecs].sort(([a], [b]) => a.localeCompare(b))) {
      const capability = codecCapabilities.get(name);
      if (flag === "-codecs") {
        lines.push(` ${decode ? "D" : "."}${encode ? "E" : "."}${type}${capability?.flags ?? "..."} ${name.padEnd(18)} ${name}`);
      } else if (flag === "-encoders" ? encode : decode) {
        for (const implementation of flag === "-encoders" ? capability!.encoders : capability!.decoders) {
          lines.push(` ${type}..... ${implementation.padEnd(18)} ${name}`);
        }
      }
    }
    lines.push("");
    return lines.join("\n");
  }

  if (flag === "-protocols") {
    return ["Supported file protocols:", "Input:", "  file", "  pipe", "  concat", "  data", "  subfile", "Output:", "  file", "  pipe", ""].join("\n");
  }

  if (flag === "-filters") {
    const filters = Object.entries(mediaFilters).flatMap(([signature, names]) =>
      names.map(name => ({ name, signature })));
    filters.sort((a, b) => a.name.localeCompare(b.name));
    return ["Filters:", ...filters.map(({ name, signature }) =>
      `  ${name.padEnd(18)} ${signature}`), ""].join("\n");
  }

  return [
    command === "ffprobe" ? "Multimedia stream analyzer (safe-bash pure-AST engine)" : "Hyper fast Audio and Video encoder (safe-bash pure-AST engine)",
    command === "ffprobe" ? "usage: ffprobe [options] input_file" : "usage: ffmpeg [options] [[infile options] -i infile]... {[outfile options] outfile}...",
    ""
  ].join("\n");
}
