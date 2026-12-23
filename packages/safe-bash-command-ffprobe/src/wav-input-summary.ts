import type { ProbeSourceRecords } from "./probe-types.js";
import { textChunks } from "./probe-text.js";
import type { StoredAudioTags } from "./tag-format.js";

/** WAV descriptors already contain the input and audio facts; no samples are read. */
export async function* wavInputSummary(
  probe: { readonly format?: ProbeSourceRecords["format"]; readonly streams: ProbeSourceRecords["streams"] },
  filename: string,
  prefix: string,
  signal: AbortSignal,
  tags?: StoredAudioTags,
): AsyncGenerator<string> {
  const format = probe.format!;
  yield `${prefix}Input #0, wav, from '`;
  yield filename;
  yield "':\n";
  if (tags) {
    if (tags.count) yield `${prefix}  Metadata:\n`;
    for await (const entry of tags.entries()) {
      signal.throwIfAborted();
      yield `${prefix}    `;
      let length = 0;
      if (typeof entry.key === "string") { yield entry.key; length = entry.key.length; }
      else for await (const part of entry.key()) { yield part; length += part.length; }
      yield " ".repeat(Math.max(0, 16 - length)) + ": ";
      yield* entry.text();
      yield "\n";
    }
  } else {
    let first = true;
    for (const key in format.tags) {
      signal.throwIfAborted();
      if (first) { yield `${prefix}  Metadata:\n`; first = false; }
      yield `${prefix}    `;
      yield key;
      yield " ".repeat(Math.max(0, 16 - key.length)) + ": ";
      const value = format.tags[key]!;
      if (typeof value === "string") yield value;
      else yield* textChunks(value, signal);
      yield "\n";
    }
  }
  const centiseconds = Math.round(Number(format.duration) * 100);
  const duration = Number.isFinite(centiseconds) && centiseconds >= 0
    ? `${String(Math.floor(centiseconds / 360000)).padStart(2, "0")}:${String(Math.floor(centiseconds / 6000) % 60).padStart(2, "0")}:${String(Math.floor(centiseconds / 100) % 60).padStart(2, "0")}.${String(centiseconds % 100).padStart(2, "0")}`
    : "N/A";
  yield `${prefix}  Duration: ${duration}, bitrate: ${format.bit_rate ? `${Math.floor(Number(format.bit_rate) / 1000)} kb/s` : "N/A"}\n`;
  for await (const stream of probe.streams) {
    signal.throwIfAborted();
    yield `${prefix}  Stream #0:${stream.index}: Audio: ${stream.codec_name ?? "unknown"}`;
    if (stream.codec_tag_string && stream.codec_tag) yield ` (${stream.codec_tag_string} / ${stream.codec_tag})`;
    if (stream.sample_rate) yield `, ${stream.sample_rate} Hz`;
    if (stream.channels) yield `, ${stream.channel_layout ?? `${stream.channels} channels`}`;
    if (stream.sample_fmt) yield `, ${stream.sample_fmt}`;
    if (stream.bit_rate) yield `, ${Math.floor(Number(stream.bit_rate) / 1000)} kb/s`;
    yield "\n";
  }
}
