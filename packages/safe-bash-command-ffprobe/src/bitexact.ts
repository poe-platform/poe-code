// FFmpeg n7.1 libavcodec/defs.h: profiles exposed by the media ASTs.
const profiles: Record<string, Record<string, string>> = {
  aac: { LC: "1", "HE-AAC": "4" },
  aac_latm: { LC: "1" },
  h264: { Baseline: "66", "Constrained Baseline": "578", Main: "77", Extended: "88",
    High: "100", "High 10": "110", "High 4:2:2": "122", "High 4:4:4 Predictive": "244" },
  hevc: { Main: "1", "Main 10": "2" },
  av1: { Main: "0", High: "1", Professional: "2" }
};

/** Apply writer-only changes to a report row already copied by optionalFields. */
export function applyBitexact(row: Record<string, unknown>, section: string): void {
  if (section === "format") delete row.format_long_name;
  if (section !== "stream") return;
  delete row.codec_long_name;
  if (typeof row.profile !== "string" || typeof row.codec_name !== "string") return;
  const numeric = profiles[row.codec_name]?.[row.profile];
  if (numeric !== undefined) row.profile = numeric;
  else if (["h264", "vp8", "vp9"].includes(row.codec_name) && row.profile.startsWith("Profile "))
    row.profile = row.profile.slice(8);
}
