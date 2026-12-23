import type { RgbaImage } from "@poe-code/image-ast/portable";
import type { MediaBudgetTracker, MediaTrack, MediaVideoFrame } from "@poe-code/mp4-ast";

export type PngVideoFrame = MediaVideoFrame & Pick<RgbaImage, "pngPalette">;

export function retainPngPalettes(track: MediaTrack, budget: MediaBudgetTracker): MediaTrack {
  if (track.codecDescriptions[0]?.codecName !== "png" || !track.decodedVideoFrames) return track;
  return { ...track, decodedVideoFrames: track.decodedVideoFrames.map((frame: PngVideoFrame, index) => {
    const data = track.samples[index]?.data;
    if (frame.pngPalette || !data || data[25] !== 3) return frame;
    // The media decoder retains RGBA only. Read the small palette chunks without
    // decoding the raster again, before filters discard the compressed samples.
    const view = new DataView(data.buffer, data.byteOffset, data.byteLength);
    let bytes: Uint8Array | undefined, transparency: Uint8Array | undefined;
    for (let offset = 8; offset + 12 <= data.length;) {
      budget.checkCpu();
      const length = view.getUint32(offset);
      if (offset + 12 + length > data.length) break;
      const type = view.getUint32(offset + 4);
      if (type === 0x49444154 || type === 0x49454e44) break; // IDAT / IEND
      if (type === 0x504c5445 && length > 0 && length <= 768 && length % 3 === 0) {
        bytes = data.subarray(offset + 8, offset + 8 + length);
      } else if (type === 0x74524e53 && length <= 256) {
        transparency = data.subarray(offset + 8, offset + 8 + length);
      }
      offset += length + 12;
    }
    return bytes ? { ...frame, pngPalette: { bytes, depth: 8, ...(transparency ? { transparency } : {}) } } : frame;
  }) };
}
