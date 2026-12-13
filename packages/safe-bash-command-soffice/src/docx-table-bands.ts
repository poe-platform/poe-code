/** Explicit flags override the packed table look; Writer defaults to 0x4a0. */
export function docxTableLook(value: string | undefined, firstRow: string | undefined, lastRow: string | undefined, noHBand: string | undefined, firstColumn: string | undefined, lastColumn: string | undefined, noVBand: string | undefined): number {
  let look = value === undefined ? 0x4a0 : Number.parseInt(value, 16);
  for (const [flag, mask] of [[firstRow, 0x20], [lastRow, 0x40], [noHBand, 0x200], [firstColumn, 0x80], [lastColumn, 0x100], [noVBand, 0x400]] as const) {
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

/** Writer alternates authored cells, so a spanning cell advances the band once. */
export function docxVerticalBand(look: number, cell: number, last: boolean): number {
  if (look & 0x400 || (cell === 0 ? look & 0x80 : last && look & 0x100)) return -1;
  return (cell + (look & 0x80 ? 1 : 0)) % 2;
}

/** Corners require both edge masks; first edges win for a single row or cell. */
export function docxTableCorner(firstRow: boolean, lastRow: boolean, firstColumn: boolean, lastColumn: boolean): number {
  if (!firstRow && !lastRow || !firstColumn && !lastColumn) return -1;
  return (firstRow ? 0 : 2) + (firstColumn ? 0 : 1);
}
