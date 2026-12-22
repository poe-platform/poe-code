import { ffmpegColors } from "./colors.js";
import type { MediaAstPlugin } from "@poe-code/mp4-ast";
import decoderDescriptions from "./decoder-descriptions.json" with { type: "json" };
import { codecCapabilities } from "./codec-capabilities.js";
import { programVersion } from "./reports.js";
import { mediaFilters } from "./filters.js";
// Recorded FFmpeg 7.0.2 descriptions and AVOptions for portable filter names.
import filterHelp from "./filter-help.json" with { type: "json" };
// Recorded FFmpeg 7.0.2 AVOptions for the supported local protocols.
import protocolHelp from "./protocol-help.json" with { type: "json" };

const inputProtocols = ["file", "pipe", "concat", "data", "subfile"];

export const streamDispositionNames: readonly string[] = [
  "default", "dub", "original", "comment", "lyrics", "karaoke", "forced",
  "hearing_impaired", "visual_impaired", "clean_effects", "attached_pic", "timed_thumbnails",
  "non_diegetic", "captions", "descriptions", "metadata", "dependent", "still_image", "multilayer"
];

const bitstreamFilterNames = [
  "aac_adtstoasc", "av1_metadata", "chomp", "filter_units",
  "h264_metadata", "h264_mp4toannexb", "hevc_metadata", "mov2textsub", "noise",
  "null", "opus_metadata", "pcm_rechunk", "setts", "text2movsub", "vp9_metadata"
];

export function formatIntrospectionOutput(
  flag: string,
  plugins: readonly MediaAstPlugin[],
  command: "ffmpeg" | "ffprobe" = "ffmpeg",
  target?: string
): string {
  if ((flag === "-h" || flag === "-?" || flag === "-help" || flag === "--help") && target?.startsWith("bsf=")) {
    const name = target.slice("bsf=".length);
    if (!bitstreamFilterNames.includes(name)) return `Unknown bit stream filter '${name}'.\n`;
  }

  if ((flag === "-h" || flag === "-?" || flag === "-help" || flag === "--help") && target?.startsWith("protocol=")) {
    const name = target.slice("protocol=".length);
    if (!inputProtocols.includes(name)) return `Unknown protocol '${name}'.\n`;
    if (Object.hasOwn(protocolHelp, name)) return protocolHelp[name as keyof typeof protocolHelp];
  }

  if ((flag === "-h" || flag === "-?" || flag === "-help" || flag === "--help") &&
    (target?.startsWith("encoder=") || target?.startsWith("decoder="))) {
    const encoding = target.startsWith("encoder=");
    const name = target.slice("encoder=".length);
    const supported = plugins.some(plugin => (encoding ? plugin.canMux : plugin.canDemux) &&
      [...plugin.supportedVideoCodecs, ...plugin.supportedAudioCodecs, ...plugin.supportedSubtitleCodecs ?? []]
        .some(codec => codecCapabilities.get(codec)?.[encoding ? "encoders" : "decoders"].includes(name)));
    if (!supported) return `Codec '${name}' is not recognized by FFmpeg.\n`;
  }

  if ((flag === "-h" || flag === "-?" || flag === "-help" || flag === "--help") && target?.startsWith("muxer=")) {
    const name = target.slice("muxer=".length);
    const plugin = plugins.find(plugin => plugin.canMux && plugin.formatName.split(",").includes(name));
    if (!plugin) return `Unknown format '${name}'.\n`;
    const lines = [`Muxer ${name} [${plugin.formatLongName}]:`];
    const extensions = name === "wav" ? plugin.extensions.filter(extension => extension === "wav") : plugin.extensions;
    const mime = name === "wav" && plugin.mimeTypes.includes("audio/x-wav") ? "audio/x-wav" : plugin.mimeTypes[0];
    if (extensions.length) lines.push(`    Common extensions: ${extensions.join(",")}.`);
    if (mime) lines.push(`    Mime type: ${mime}.`);
    if ((name === "wav" || name === "w64") && plugin.supportedAudioCodecs.includes("pcm_s16le")) {
      lines.push("    Default audio codec: pcm_s16le.");
    }
    return lines.join("\n") + "\n";
  }

  if ((flag === "-h" || flag === "-?" || flag === "-help" || flag === "--help") && target?.startsWith("filter=")) {
    const name = target.slice("filter=".length);
    if (!Object.values(mediaFilters).some(names => names.includes(name))) return `Unknown filter '${name}'.\n`;
    if (Object.hasOwn(filterHelp, name)) return filterHelp[name as keyof typeof filterHelp];
  }

  if ((flag === "-h" || flag === "-?" || flag === "-help" || flag === "--help") && target?.startsWith("demuxer=")) {
    const name = target.slice("demuxer=".length);
    const plugin = plugins.find(plugin => plugin.canDemux && plugin.formatName.split(",").includes(name));
    if (!plugin) return `Unknown format '${name}'.\n`;
    return `Demuxer ${plugin.formatName} [${plugin.formatLongName}]:\n`
      + (plugin.id === "wav" ? "WAV demuxer AVOptions:\n"
        + "  -ignore_length     <boolean>    .D......... Ignore length (default false)\n"
        + "  -max_size          <int>        .D......... max size of single packet (from 0 to 2147483647) (default 0)\n\n" : "");
  }

  if (flag === "-L") {
    return `safe-bash-command-${command} (portable ${command} implementation)

MIT License

Copyright (c) 2026 Poe Platform

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.

Third-party components retain their own licenses; see the package LICENSE and dependency notices.
`;
  }

  if ((flag === "-h" || flag === "-?" || flag === "-help" || flag === "--help") && target?.startsWith("decoder=")) {
    const name = target.slice("decoder=".length);
    const description = decoderDescriptions[name as keyof typeof decoderDescriptions] ?? name;
    // Native AVCodec buffer allocation, parameter-change and threading flags
    // are not capabilities of the portable pixel/PCM/text implementation.
    return [`Decoder ${name} [${description}]:`, "    General capabilities: none",
      "    Threading capabilities: none", ""].join("\n");
  }

  if (flag === "-buildconf") {
    return `\n  configuration:\n    ${programVersion.configuration}\n`;
  }
  if (flag === "-hwaccels") return "Hardware acceleration methods:\n\n";
  if (flag === "-dispositions") return streamDispositionNames.join("\n") + "\n";

  if (flag === "-version" || flag === "--version") {
    const astIds = plugins.map((p) => p.id).join(", ");
    return [
      `${command} version ${programVersion.version} ${programVersion.copyright}`,
      `  built with @poe-code/mp4-ast (registered ASTs: ${astIds || "none"})`,
      `  ${programVersion.configuration}`,
      ""
    ].join("\n");
  }

  if (flag === "-colors") {
    return [
      `${"name".padEnd(32)} #RRGGBB`,
      ...Object.entries(ffmpegColors).map(([name, rgb]) =>
        `${name.padEnd(32)} #${rgb.map(value => value.toString(16).padStart(2, "0")).join("")}`),
      ""
    ].join("\n");
  }

  if (flag === "-devices") {
    return "Devices:\n D. = Demuxing supported\n .E = Muxing supported\n --\n";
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

  if (flag === "-layouts") {
    const channels = [
      ["FL", "front left"],
      ["FR", "front right"],
      ["FC", "front center"],
      ["LFE", "low frequency"],
      ["BL", "back left"],
      ["BR", "back right"],
      ["FLC", "front left-of-center"],
      ["FRC", "front right-of-center"],
      ["BC", "back center"],
      ["SL", "side left"],
      ["SR", "side right"],
      ["TC", "top center"],
      ["TFL", "top front left"],
      ["TFC", "top front center"],
      ["TFR", "top front right"],
      ["TBL", "top back left"],
      ["TBC", "top back center"],
      ["TBR", "top back right"],
      ["DL", "downmix left"],
      ["DR", "downmix right"],
      ["WL", "wide left"],
      ["WR", "wide right"],
      ["SDL", "surround direct left"],
      ["SDR", "surround direct right"],
      ["LFE2", "low frequency 2"],
      ["TSL", "top side left"],
      ["TSR", "top side right"],
      ["BFC", "bottom front center"],
      ["BFL", "bottom front left"],
      ["BFR", "bottom front right"]
    ];
    const layouts = [
      ["mono", "FC"],
      ["stereo", "FL+FR"],
      ["2.1", "FL+FR+LFE"],
      ["3.0", "FL+FR+FC"],
      ["3.0(back)", "FL+FR+BC"],
      ["4.0", "FL+FR+FC+BC"],
      ["quad", "FL+FR+BL+BR"],
      ["quad(side)", "FL+FR+SL+SR"],
      ["3.1", "FL+FR+FC+LFE"],
      ["5.0", "FL+FR+FC+BL+BR"],
      ["5.0(side)", "FL+FR+FC+SL+SR"],
      ["4.1", "FL+FR+FC+LFE+BC"],
      ["5.1", "FL+FR+FC+LFE+BL+BR"],
      ["5.1(side)", "FL+FR+FC+LFE+SL+SR"],
      ["6.0", "FL+FR+FC+BC+SL+SR"],
      ["6.0(front)", "FL+FR+FLC+FRC+SL+SR"],
      ["hexagonal", "FL+FR+FC+BL+BR+BC"],
      ["6.1", "FL+FR+FC+LFE+BC+SL+SR"],
      ["6.1(back)", "FL+FR+FC+LFE+BL+BR+BC"],
      ["6.1(front)", "FL+FR+LFE+FLC+FRC+SL+SR"],
      ["7.0", "FL+FR+FC+BL+BR+SL+SR"],
      ["7.0(front)", "FL+FR+FC+FLC+FRC+SL+SR"],
      ["7.1", "FL+FR+FC+LFE+BL+BR+SL+SR"],
      ["7.1(wide)", "FL+FR+FC+LFE+BL+BR+FLC+FRC"],
      ["7.1(wide-side)", "FL+FR+FC+LFE+FLC+FRC+SL+SR"],
      ["octagonal", "FL+FR+FC+BL+BR+BC+SL+SR"],
      ["hexadecagonal", "FL+FR+FC+BL+BR+BC+SL+SR+TFL+TFC+TFR+TBL+TBC+TBR+WL+WR"],
      ["downmix", "DL+DR"],
      ["22.2", "FL+FR+FC+LFE+BL+BR+FLC+FRC+BC+SL+SR+TC+TFL+TFC+TFR+TBL+TBC+TBR+LFE2+TSL+TSR+BFC+BFL+BFR"]
    ];
    return [
      "Individual channels:", "NAME           DESCRIPTION",
      ...channels.map(([name, description]) => `${name!.padEnd(15)}${description}`),
      "", "Standard channel layouts:", "NAME           DECOMPOSITION",
      ...layouts.map(([name, decomposition]) => `${name!.padEnd(15)}${decomposition}`), ""
    ].join("\n");
  }

  if (flag === "-protocols") {
    return ["Supported file protocols:", "Input:", ...inputProtocols.map(name => `  ${name}`), "Output:", "  file", "  pipe", ""].join("\n");
  }

  if (flag === "-bsfs") {
    return [
      "Bitstream filters:", ...bitstreamFilterNames, "", ""
    ].join("\n");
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
