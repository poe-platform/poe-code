// Pandoc's simple plain tables use display columns, with two extra columns
// in each field and one space between fields.
export function plainCharacterWidth(character: string): number {
  const point = character.codePointAt(0)!;
  if (/\p{Mark}|\p{Format}/u.test(character)) return 0;
  if ((point >= 0x1100 && point <= 0x115f) || point === 0x2329 || point === 0x232a
    || (point >= 0x2e80 && point <= 0xa4cf) || (point >= 0xac00 && point <= 0xd7a3)
    || (point >= 0xf900 && point <= 0xfaff) || (point >= 0xfe10 && point <= 0xfe19)
    || (point >= 0xfe30 && point <= 0xfe6f) || (point >= 0xff01 && point <= 0xff60)
    || (point >= 0xffe0 && point <= 0xffe6) || (point >= 0x1f300 && point <= 0x1faff)
    || (point >= 0x20000 && point <= 0x3fffd)) return 2;
  return 1;
}

export function plainCellLeftPadding(alignment: string, padding: number): number {
  return alignment === "AlignRight" ? padding : alignment === "AlignCenter" ? Math.floor(padding / 2) : 0;
}
