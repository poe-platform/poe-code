export interface HeifRuntime {
  HEAPU8: Uint8Array;
  _malloc(bytes: number): number;
  _free(pointer: number): void;
  _codec_error(): number;
  _codec_close(): void;
  _codec_decode(pointer: number, length: number): number;
  _codec_depth(): number;
  _codec_oriented(): number;
  _codec_width(): number;
  _codec_height(): number;
  _codec_pixels(): number;
  _codec_stride(): number;
  _codec_create(width: number, height: number, depth: number, monochrome: number): number;
  _codec_profile(pointer: number, length: number): number;
  _codec_clli(maximum: number, average: number): void;
  _codec_cicp(primaries: number, transfer: number, matrix: number, fullRange: number): number;
  _codec_encode(av1: number, quality: number, lossless: number, alpha: number, orientation: number, chroma: number, speed: number, downsampling: number): number;
  _codec_output(): number;
  _codec_output_size(): number;
}
export default function createHeifRuntime(options: { locateFile(path: string): string; printErr(message: string): void }): HeifRuntime;
