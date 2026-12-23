// AV_DISPOSITION_* bits from FFmpeg 7.0.2; bits 13–15 are unassigned.
const dispositionBits: Readonly<Record<string, number>> = {
  default: 1 << 0, dub: 1 << 1, original: 1 << 2, comment: 1 << 3,
  lyrics: 1 << 4, karaoke: 1 << 5, forced: 1 << 6,
  hearing_impaired: 1 << 7, visual_impaired: 1 << 8, clean_effects: 1 << 9,
  attached_pic: 1 << 10, timed_thumbnails: 1 << 11, non_diegetic: 1 << 12,
  captions: 1 << 16, descriptions: 1 << 17, metadata: 1 << 18,
  dependent: 1 << 19, still_image: 1 << 20, multilayer: 1 << 21
};

export function parseWebvttKind(value: string): number {
  if (value === "subtitles") return 0;
  if (value === "captions" || value === "descriptions" || value === "metadata") return dispositionBits[value]!;
  const mask = Number(value);
  // Validate before any bitwise conversion can wrap an out-of-range value.
  if (!value || !Number.isInteger(mask) || mask < 0 || mask > 2147483647)
    throw new Error("-kind requires subtitles, captions, descriptions, metadata or an integer from 0 to 2147483647");
  for (const char of value) if (char < "0" || char > "9")
    throw new Error("-kind requires a decimal integer or a WebVTT kind name");
  return mask;
}

export function webvttDisposition(mask: number): Record<string, number> {
  return Object.fromEntries(Object.entries(dispositionBits).map(([name, bit]) => [name, Number((mask & bit) !== 0)]));
}
