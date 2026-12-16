import type { MediaDocument } from "@poe-code/mp4-ast";

// The containers with codec-tag tables validate the requested tag before writing
// their header. Containers such as raw PCM, FLAC and Ogg do not use this option.
const waveTags: Readonly<Record<string, number>> = {
  pcm_u8: 1, pcm_s16le: 1, pcm_s24le: 1, pcm_s32le: 1, pcm_s64le: 1,
  pcm_f32le: 3, pcm_f64le: 3, pcm_alaw: 6, pcm_mulaw: 7,
  adpcm_ms: 2, adpcm_ima_wav: 17, adpcm_yamaha: 32, adpcm_g726: 69,
  mp2: 80, mp3: 85, aac: 255, ac3: 8192, dts: 8193, flac: 61868
};
const movTags: Readonly<Record<string, readonly string[]>> = {
  aac: ["mp4a"], mp3: [".mp3"], alac: ["alac"], ac3: ["ac-3"], eac3: ["ec-3"],
  opus: ["Opus"], flac: ["fLaC"], amr_nb: ["samr"], amr_wb: ["sawb"],
  pcm_u8: ["raw "], pcm_s8: ["sowt"], pcm_s16le: ["sowt", "lpcm"], pcm_s16be: ["twos", "lpcm"],
  pcm_s24le: ["in24", "lpcm"], pcm_s24be: ["in24", "lpcm"],
  pcm_s32le: ["in32", "lpcm"], pcm_s32be: ["in32", "lpcm"],
  pcm_f32le: ["fl32", "lpcm"], pcm_f32be: ["fl32", "lpcm"],
  pcm_f64le: ["fl64", "lpcm"], pcm_f64be: ["fl64", "lpcm"],
  pcm_mulaw: ["ulaw"], pcm_alaw: ["alaw"], adpcm_ima_qt: ["ima4"]
};

function codecTag(value: string): number {
  const number = value.trimStart();
  const sign = number.startsWith("-") ? -1 : 1;
  const unsigned = number.startsWith("-") || number.startsWith("+") ? number.slice(1) : number;
  const hex = unsigned.toLowerCase().startsWith("0x");
  const radix = hex ? 16 : unsigned.startsWith("0") ? 8 : 10;
  const digits = hex ? unsigned.slice(2) : unsigned;
  if (digits && [...digits].every(char => "0123456789abcdef".indexOf(char.toLowerCase()) >= 0 &&
      "0123456789abcdef".indexOf(char.toLowerCase()) < radix)) {
    return (sign * Number.parseInt(digits, radix)) >>> 0;
  }
  let tag = 0;
  for (let i = 0; i < Math.min(4, value.length); i++) tag |= (value.charCodeAt(i) & 255) << (i * 8);
  return tag >>> 0;
}

export function validateAudioTag(doc: MediaDocument, format: string, codec: string | undefined, value: string | undefined): void {
  if (value === undefined) return;
  const tag = codecTag(value);
  if (tag === 0) return;
  const wave = ["wav", "w64", "avi", "mkv", "webm"].includes(format);
  const mov = format === "mov";
  const mp4 = format === "mp4" || format === "3gp";
  if (!wave && !mov && !mp4 && format !== "aiff" && format !== "caf") return;
  for (const track of doc.tracks) {
    if (track.type !== "audio") continue;
    for (const description of track.codecDescriptions) {
      const outputCodec = codec === "copy" ? description.codecName : codec ??
        (["wav", "w64", "avi"].includes(format) ? "pcm_s16le" : description.codecName);
      let tags: readonly string[] | undefined;
      if (mov) tags = movTags[outputCodec ?? ""];
      else if (mp4) tags = ({
        aac: ["mp4a"], mp3: ["mp4a"], mp2: ["mp4a"], alac: ["alac"],
        ac3: ["ac-3"], eac3: ["ec-3"], opus: ["Opus"], flac: ["fLaC"],
        amr_nb: ["samr"], amr_wb: ["sawb"],
        pcm_s16le: ["ipcm"], pcm_s16be: ["ipcm"], pcm_s24le: ["ipcm"], pcm_s24be: ["ipcm"],
        pcm_s32le: ["ipcm"], pcm_s32be: ["ipcm"], pcm_f32le: ["fpcm"], pcm_f64le: ["fpcm"]
      } as Record<string, string[]>)[outputCodec ?? ""];
      else if (format === "caf") tags = outputCodec?.startsWith("pcm_") && !["pcm_alaw", "pcm_mulaw"].includes(outputCodec)
        ? ["lpcm"] : movTags[outputCodec ?? ""];
      else if (format === "aiff") tags = outputCodec === "pcm_s8" || outputCodec?.endsWith("be") && outputCodec.startsWith("pcm_s")
        ? ["NONE", "twos"] : movTags[outputCodec ?? ""];
      if (wave ? waveTags[outputCodec ?? ""] !== tag : !tags?.some(expected => codecTag(expected) === tag)) {
        throw new Error(`Tag ${value} incompatible with output codec ${outputCodec}`);
      }
    }
  }
}
