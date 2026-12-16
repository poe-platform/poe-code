// Container codec names also describe packets that can only be probed or copied.
// Only codecs with a portable pixel/PCM/text implementation belong here.
// Flags follow FFmpeg's intra-only, lossy and lossless codec columns.
export const codecCapabilities = new Map<string, {
  flags: string;
  decoders: readonly string[];
  encoders: readonly string[];
}>([
  ...["rawvideo", "png", "bmp", "ppm", "pgm", "pbm", "pam", "qoi", "targa", "tiff", "exr"]
    .map(name => [name, { flags: "I.S", decoders: [name], encoders: [name] }] as const),
  ...["flac", "alac", "wavpack", "pcm_s8", "pcm_u8", "pcm_s16le", "pcm_s16be",
    "pcm_s24le", "pcm_s24be", "pcm_s32le", "pcm_s32be", "pcm_s64le", "pcm_s64be",
    "pcm_u16le", "pcm_u16be", "pcm_u24le", "pcm_u24be", "pcm_u32le", "pcm_u32be",
    "pcm_f32le", "pcm_f32be", "pcm_f64le", "pcm_f64be", "gif"]
    .map(name => [name, { flags: "..S", decoders: [name], encoders: [name] }] as const),
  ...["aac", "g726", "g726le", "g722", "adpcm_ima_wav", "adpcm_ms", "adpcm_yamaha",
    "adpcm_ima_qt", "pcm_mulaw", "pcm_alaw", "mjpeg"]
    .map(name => [name, { flags: "IL.", decoders: [name], encoders: [name] }] as const),
  ...["subrip", "webvtt", "ass", "mov_text"]
    .map(name => [name, { flags: "...", decoders: [name], encoders: [name] }] as const),
  ["h264", { flags: ".LS", decoders: ["h264"], encoders: ["h264", "libx264"] }],
  ["webp", { flags: "ILS", decoders: ["webp"], encoders: ["webp", "libwebp", "libwebp_anim"] }],
  ["mp3", { flags: ".L.", decoders: ["mp3"], encoders: ["mp3", "libmp3lame"] }],
  ["opus", { flags: ".L.", decoders: ["opus"], encoders: ["opus", "libopus"] }],
  ["vorbis", { flags: ".L.", decoders: ["vorbis"], encoders: ["vorbis", "libvorbis"] }],
  ["amr_nb", { flags: ".L.", decoders: ["amr_nb"], encoders: ["amr_nb", "libopencore_amrnb"] }],
  ["amr_wb", { flags: ".L.", decoders: ["amr_wb"], encoders: ["amr_wb", "libvo_amrwbenc"] }],
  ["aac_latm", { flags: ".L.", decoders: ["aac_latm"], encoders: [] }],
  ["apng", { flags: "..S", decoders: ["apng"], encoders: [] }],
]);
