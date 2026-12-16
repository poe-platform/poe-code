// RIFF codec tags are also used by ASF and NUT stream headers.
export const videoCodecTags: Readonly<Record<string, string>> = {
  H264: "h264", X264: "h264", avc1: "h264", HEVC: "hevc", H265: "hevc", hvc1: "hevc",
  FMP4: "mpeg4", DIVX: "mpeg4", XVID: "mpeg4", MP4V: "mpeg4", mp4v: "mpeg4",
  MPG1: "mpeg1video", MPG2: "mpeg2video", MPEG: "mpeg2video",
  WMV1: "wmv1", WMV2: "wmv2", WMV3: "wmv3", WVC1: "vc1",
  MP41: "msmpeg4v1", MP42: "msmpeg4v2", MP43: "msmpeg4v3",
  MJPG: "mjpeg", JPEG: "mjpeg", FFV1: "ffv1", HFYU: "huffyuv",
  VP80: "vp8", VP90: "vp9", AV01: "av1", FLV1: "flv1", THEO: "theora"
};

export const audioCodecTags: Readonly<Record<number, string>> = {
  0x0002: "adpcm_ms", 0x0006: "pcm_alaw", 0x0007: "pcm_mulaw", 0x0011: "adpcm_ima_wav",
  0x0050: "mp2", 0x0055: "mp3", 0x00ff: "aac", 0x0160: "wmav1", 0x0161: "wmav2",
  0x0162: "wmapro", 0x0163: "wmalossless", 0x2000: "ac3", 0x2001: "dts",
  0x566f: "vorbis", 0x5756: "wavpack", 0xf1ac: "flac"
};
