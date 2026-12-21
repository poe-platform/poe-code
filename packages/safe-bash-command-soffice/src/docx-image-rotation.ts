import type {RetainedImage} from "./retained-blocks.js";

/** DrawingML angles are signed 32-bit integers in 1/60000 clockwise degrees. */
export function docxImageRotation(value: string | undefined): number {
  if (value === undefined) return 0;
  if (value.length > 64) throw new Error("Invalid DOCX image rotation");
  value = value.trim();
  const digits = value.startsWith("-") || value.startsWith("+") ? value.slice(1) : value;
  if (!digits || [...digits].some(character => character < "0" || character > "9")) throw new Error("Invalid DOCX image rotation");
  const angle = Number(value);
  if (!Number.isInteger(angle) || angle < -2147483648 || angle > 2147483647) throw new Error("Invalid DOCX image rotation");
  return (angle % 21600000) / 60000;
}

/** Rotate PDF user space clockwise around the picture's existing center. */
export function docxImageRotationMatrix(rotation: number, x: number, y: number, width: number, height: number): number[] {
  const radians = rotation * Math.PI / 180, cos = Math.cos(radians), sin = Math.sin(radians);
  const cx = x + width / 2, cy = y + height / 2;
  return [cos, -sin, sin, cos, cx - cos * cx - sin * cy, cy + sin * cx - cos * cy];
}

/** Keep original pixels and rotation, expressing Writer's inline slot in margins. */
export function docxInlineImageMargins(width: number, height: number, rotation: number, margins: RetainedImage["margins"]): RetainedImage["margins"] {
  if (!margins || rotation % 180 === 0) return margins;
  const radians = rotation * Math.PI / 180;
  const snapHeight = Math.round((Math.abs(width * Math.sin(radians)) + Math.abs(height * Math.cos(radians))) * 20) / 20;
  // GraphicImport swaps the MSO base width in this quadrant. Its horizontal
  // margins can be negative, so diagonal paint may extend beyond that slot.
  const degrees = ((rotation % 180) + 180) % 180;
  const horizontal = degrees >= 45 && degrees < 135 ? (height - width) / 2 : 0;
  const vertical = (snapHeight - height) / 2;
  return {left: (margins.left ?? 0) + horizontal, right: (margins.right ?? 0) + horizontal,
    top: (margins.top ?? 0) + vertical, bottom: (margins.bottom ?? 0) + vertical};
}
