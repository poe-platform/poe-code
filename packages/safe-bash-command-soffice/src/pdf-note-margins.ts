/** Writer's margin export paints the page at 75%, centered vertically, while
 * keeping its paper size. The WASM sidebar only exposes its overflow ellipses,
 * anchor highlight and connector; it does not print complete comment text. */
export function pdfNoteMargin(rect: readonly number[], width: number, height: number, index: number, count: number): string {
  const [left, bottom, right, top] = rect as readonly [number, number, number, number];
  const color = index % 2 ? "0.3411764706 0.6156862745 0.1098039216" : "0.0235294118 0.2745098039 0.6352941176";
  const light = index % 2 ? "0.8549019608 0.9725490196 0.7568627451" : "0.8470588235 0.9098039216 1";
  // Sidebar border: 2px; bend: 350 twips; page inset: 5px (96 DPI).
  const edge = width + 1.5, bend = width - 17.5;
  const noteY = height - 3.75 - index * (height - 7.5) / count;
  const anchorY = bottom - 1.4;
  let commands = `q\n${light} rg\n${left} ${bottom} ${Math.max(0.05, right - left)} ${top - bottom} re f\n${color} rg\n${right} ${anchorY + 5.25} m ${right - 3.75} ${anchorY - 2.25} l ${right + 3.75} ${anchorY - 2.25} l h f\n${color} RG\n0.1 w [3.75 2.25] 0 d\n${right} ${anchorY} m ${bend} ${anchorY} l ${edge} ${noteY} l S\n`;
  // The three overflow dots are paths, so no extra font or full note payload
  // is loaded merely to paint the clipped WASM sidebar.
  for (let dot = 0; dot < 3; dot++) {
    const x = width - 21 + dot * 2.2, y = noteY + 7.8, r = .4, c = .220914;
    commands += `${x + r} ${y} m ${x + r} ${y + c} ${x + c} ${y + r} ${x} ${y + r} c ${x - c} ${y + r} ${x - r} ${y + c} ${x - r} ${y} c ${x - r} ${y - c} ${x - c} ${y - r} ${x} ${y - r} c ${x + c} ${y - r} ${x + r} ${y - c} ${x + r} ${y} c f\n`;
  }
  return commands + "Q\n";
}
