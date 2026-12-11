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
