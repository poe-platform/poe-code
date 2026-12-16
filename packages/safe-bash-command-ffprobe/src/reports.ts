/** Portable build identity, shared by the banner and structured report. */
export const programVersion = {
  version: "7.1-safe-bash",
  copyright: "Safe Bash portable media runtime",
  compiler_ident: "TypeScript",
  configuration: "pure-AST; no native FFmpeg libraries"
};

/** Pixel layouts accepted by this command's rawvideo reader. */
export const pixelFormats = [
  { name: "yuv420p", nb_components: 3, log2_chroma_w: 1, log2_chroma_h: 1, bits_per_pixel: 12,
    flags: { big_endian: 0, palette: 0, bitstream: 0, hwaccel: 0, planar: 1, rgb: 0, alpha: 0 } },
  { name: "rgb24", nb_components: 3, bits_per_pixel: 24,
    flags: { big_endian: 0, palette: 0, bitstream: 0, hwaccel: 0, planar: 0, rgb: 1, alpha: 0 } }
].map(format => ({ ...format, components: Array.from({ length: format.nb_components }, (_, index) => ({ index: index + 1, bit_depth: 8 })) }));
