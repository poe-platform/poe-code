/** Explicit flags override the packed table look; Writer defaults to 0x4a0. */
export function docxTableLook(value: string | undefined, firstRow: string | undefined, lastRow: string | undefined, noHBand: string | undefined): number {
  let look = value === undefined ? 0x4a0 : Number.parseInt(value, 16);
  for (const [flag, mask] of [[firstRow, 0x20], [lastRow, 0x40], [noHBand, 0x200]] as const) {
    if (flag === undefined) continue;
    if (["1", "true", "on"].includes(flag)) look |= mask;
    else look &= ~mask;
  }
  return look;
}

/** First/last row selectors take precedence over horizontal bands. */
export function docxHorizontalBand(look: number, row: number, last: boolean, header: boolean): number {
  if (look & 0x200 || (row === 0 ? look & 0x20 : last ? look & 0x40 : header)) return -1;
  return (row + (look & 0x20 ? 1 : 0)) % 2;
}
