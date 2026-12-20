import { isProbeText } from "./probe-text.js";

export function parseOptionalFields(value: string, current: "auto" | "always" | "never" = "auto"): "auto" | "always" | "never" {
  const mode = value.toLowerCase();
  if (mode === "auto" || mode === "always" || mode === "never") return mode;
  // FFprobe only parses a numeric mode while the current mode is auto.
  if (current !== "auto") return current;
  const number = value.trim() === "" ? NaN : Number(value);
  if (number === 1) return "always";
  if (number === 0) return "never";
  if (number === -1) return "auto";
  throw new Error(`Expected number for show_optional_fields but found: ${value}`);
}

// FFprobe's declared order, independent of container metadata insertion order.
const fieldOrder: Record<string, readonly string[]> = {
  stream: [
    "index", "codec_name", "codec_long_name", "profile", "codec_type", "codec_tag_string", "codec_tag",
    "mime_codec_string", "width", "height", "coded_width", "coded_height", "closed_captions", "film_grain",
    "has_b_frames", "sample_aspect_ratio", "display_aspect_ratio", "pix_fmt", "level", "color_range",
    "color_space", "color_transfer", "color_primaries", "chroma_location", "field_order", "refs",
    "is_avc", "nal_length_size", "sample_fmt", "sample_rate", "channels", "channel_layout",
    "bits_per_sample", "initial_padding", "id", "r_frame_rate", "avg_frame_rate", "time_base",
    "start_pts", "start_time", "duration_ts", "duration", "bit_rate", "max_bit_rate", "bits_per_raw_sample",
    "nb_frames", "nb_read_frames", "nb_read_packets", "extradata", "extradata_size", "extradata_hash",
    "disposition", "tags", "side_data_list"
  ],
  format: [
    "filename", "nb_streams", "nb_programs", "nb_stream_groups", "format_name", "format_long_name",
    "start_time", "duration", "size", "bit_rate", "probe_score", "tags"
  ]
};

// Only known optional metadata receives a fallback; arbitrary selected fields
// and nested tags must never be invented or treated as missing metadata.
export function optionalFields<T>(row: Record<string, T>, section: string,
  mode: "auto" | "always" | "never" | undefined, writer: string): Record<string, T | string> {
  // FFprobe suppresses available strings too, without reading source-backed text.
  if (mode === "never") row = Object.fromEntries(Object.entries(row)
    .filter(([, value]) => typeof value !== "string" && !isProbeText(value)));
  const order = fieldOrder[section];
  if (!order) return { ...row };
  const defaults: Record<string, string> = section === "stream" ? {
    profile: "unknown",
    ...(row.codec_type === "audio" ? { channel_layout: "unknown" } : {}),
    id: "N/A", start_pts: "N/A", start_time: "N/A", duration_ts: "N/A", duration: "N/A",
    bit_rate: "N/A", max_bit_rate: "N/A", bits_per_raw_sample: "N/A",
    nb_frames: "N/A", nb_read_frames: "N/A", nb_read_packets: "N/A"
  } : section === "format" ? {
    start_time: "N/A", duration: "N/A", size: "N/A", bit_rate: "N/A"
  } : {};
  const show = mode === "always" || mode !== "never" && writer.split(":")[0]!.split("=")[0]!.toLowerCase() !== "json";
  const result: Record<string, T | string> = {};
  for (const key of new Set([...order, ...Object.keys(row)])) {
    const value = row[key], fallback = defaults[key];
    if (fallback !== undefined && (value === undefined || value === fallback)) {
      if (show) result[key] = fallback;
    } else if (Object.hasOwn(row, key)) result[key] = value!;
  }
  return result;
}
