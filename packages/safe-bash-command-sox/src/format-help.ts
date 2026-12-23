// Capabilities of the codecs available to this command, not the full native build.
export const formatHelp = new Map<string, string>([
  ["wav", "Format: wav\nDescription: Microsoft WAV (RIFF WAVE)\nReads: yes\nWrites: yes\nSupported PCM encodings:\n  8-bit unsigned integer PCM\n  16-, 24-, 32-bit signed integer PCM\n  32-, 64-bit floating-point PCM\n"],
  ["aiff", "Format: aiff\nDescription: AIFF files used on Apple IIc/IIgs and SGI\nAlso handles: aif\nReads: yes\nWrites:\n  32-bit Signed Integer PCM (32-bit precision)\n  24-bit Signed Integer PCM (24-bit precision)\n  16-bit Signed Integer PCM (16-bit precision)\n   8-bit Signed Integer PCM (8-bit precision)\n"],
  ["au", "Format: au\nDescription: PCM file format used widely on Sun systems\nAlso handles: snd\nReads: yes\nWrites:\n   8-bit u-law (14-bit precision)\n   8-bit A-law (13-bit precision)\n   8-bit Signed Integer PCM (8-bit precision)\n  16-bit Signed Integer PCM (16-bit precision)\n  24-bit Signed Integer PCM (24-bit precision)\n  32-bit Signed Integer PCM (32-bit precision)\n  32-bit Floating Point PCM (25-bit precision)\n  64-bit Floating Point PCM (54-bit precision)\n"],
  ["flac", "Format: flac\nDescription: Free Lossless Audio CODEC compressed audio\nReads: yes\nWrites:\n  16-bit FLAC (16-bit precision)\n  24-bit FLAC (24-bit precision)\n"],
  ["ogg", "Format: vorbis\nDescription: Xiph.org's ogg-vorbis lossy compression\nAlso handles: ogg\nReads: yes\nWrites:\n  Vorbis (16-bit precision)\n"],
  ["raw", "Format: raw\nDescription: Raw PCM, mu-law, or A-law\nReads: yes\nWrites:\n  32-bit Signed Integer PCM (32-bit precision)\n  24-bit Signed Integer PCM (24-bit precision)\n  16-bit Signed Integer PCM (16-bit precision)\n   8-bit Signed Integer PCM (8-bit precision)\n  32-bit Unsigned Integer PCM (32-bit precision)\n  24-bit Unsigned Integer PCM (24-bit precision)\n  16-bit Unsigned Integer PCM (16-bit precision)\n   8-bit Unsigned Integer PCM (8-bit precision)\n   8-bit u-law (14-bit precision)\n   8-bit A-law (13-bit precision)\n  64-bit Floating Point PCM (54-bit precision)\n  32-bit Floating Point PCM (25-bit precision)\n"]
]);

for (const [alias, name] of [["aif", "aiff"], ["snd", "au"], ["vorbis", "ogg"]] as const) {
  formatHelp.set(alias, formatHelp.get(name)!);
}
