import glyphs from "./spectrogram-font.json" with { type: "json" };

// SoX 14.4.2's five-pixel glyphs, including printable ASCII and its fallback. Each row
// contains five bits; the twelve-row cell advances by six pixels.
const font: Readonly<Record<string, readonly number[]>> = glyphs;

function ticks(end: number, count: number) {
  if (!count) return { limit: end, step: Math.round(Math.max(1, 10 * end)), prefix: "" };
  const minimum = 10 * end / count;
  const decade = 10 ** Math.floor(Math.log10(minimum));
  const step = [1, 2, 5, 10].find(value => value * decade >= minimum)! * decade;
  const exponent = Math.floor(Math.log10(step) / 3);
  const scale = 1000 ** -exponent;
  return { limit: 10 * end * scale, step: Math.round(step * scale),
    prefix: exponent === 0 ? "" : "pnum kMGTPE"[exponent + 4]! };
}

export function spectrogramAxes(
  raster: Uint8Array, width: number, height: number, duration: number, sampleRate: number, maximum: number, quantisation: number,
  suppressAxes: boolean, title: string | undefined, comment: string, checkpoint: () => void
): void {
  const columns = width + 144, rows = height + (title === undefined ? 78 : 98);
  const pixel = (x: number, y: number, color: number) => {
    if (x >= 0 && x < columns && y >= 0 && y < rows)
      raster[(rows - 1 - y) * (columns + 1) + x + 1] = color;
  };
  const text = (label: string, x: number, y: number, color: number, vertical = false) => {
    for (const character of label) {
      checkpoint();
      const glyph = font[character] ?? font["\u007f"]!;
      for (let row = 0; row < 12; row++)
        for (let column = 0; column < 5; column++)
          if (glyph[row]! & (16 >> column))
            pixel(x + (vertical ? row : column), y + (vertical ? column : -row), color);
      if (vertical) y += 6;
      else x += 6;
    }
  };

  if (title !== undefined && title.length * 6 <= columns)
    text(title, Math.trunc((columns - title.length * 6) / 2), rows - 12, 1);
  // Native text uses one fallback glyph per non-ASCII UTF-8 byte and omits
  // comments that do not fit. Bound conversion by the existing canvas width.
  if (comment.length * 6 <= columns) {
    let footer = "";
    for (const character of comment) {
      checkpoint();
      const code = character.codePointAt(0)!;
      footer += code < 128 ? character : "\u007f".repeat(code < 0x800 ? 2 : code < 0x10000 ? 3 : 4);
      if (footer.length * 6 > columns) break;
    }
    if (footer.length * 6 <= columns) text(footer, 1, 12, 1);
  }
  if (!suppressAxes) {
    for (let x = 57; x <= 58 + width; x++) {
      if (x % 1024 === 0) checkpoint();
      pixel(x, 47, 3);
      pixel(x, 48 + height, 3);
    }
    for (let y = 48; y < 48 + height; y++) {
      pixel(57, y, 3);
      pixel(58 + width, y, 3);
    }
  }
  const time = ticks(duration, Math.floor(width / 27));
  const timeLabel = `Time (${time.prefix}s)`;
  text(timeLabel, 58 + Math.trunc((width - 6 * timeLabel.length) / 2), 24, 1);
  for (let tick = 0; tick <= time.limit; tick += time.step) {
    checkpoint();
    const x = Math.round(tick / time.limit * width);
    for (let length = 0; length < (suppressAxes ? 2 : 3); length++) {
      pixel(57 + x, 47 - length, 3);
      pixel(57 + x, 48 + height + length, 3);
    }
    if (time.step === 5 && tick % 10) continue;
    const label = String(tick / 10);
    text(label, 58 + x - 3 * label.length, 42, 2);
    text(label, 58 + x - 3 * label.length, 62 + height, 2);
  }
  const frequency = ticks(sampleRate / 2, Math.floor((height - 1) / 18));
  const frequencyLabel = `Frequency (${frequency.prefix}Hz)`;
  text(frequencyLabel, 10, 48 + Math.trunc((height - 6 * frequencyLabel.length) / 2), 1, true);
  for (let tick = 0; tick <= frequency.limit; tick += frequency.step) {
    checkpoint();
    const y = 48 + Math.round(tick / frequency.limit * (height - 1));
    for (let length = 0; length < (suppressAxes ? 2 : 3); length++) {
      pixel(57 - length, y, 3);
      pixel(58 + width + length, y, 3);
    }
    if (frequency.step === 5 && tick % 10) continue;
    const label = tick ? String(tick / 10) : "DC";
    text(label.padStart(5), 24, y + 5, 2);
    text(label, 64 + width, y + 5, 2);
  }
  const scaleHeight = Math.min(400, height), base = 48 + Math.trunc((height - scaleHeight) / 2);
  text("dBFS", columns - 43, base - 13, 1);
  for (let y = 0; y < scaleHeight; y++) {
    // Keep the floating-point dB conversion used by the native color scale.
    const db = 120 * (y / (scaleHeight - 1) - 1);
    const color = 4 + (db >= 0 ? quantisation + 1 : Math.floor(1 + (1 + db / 120) * quantisation));
    for (let x = columns - 49; x < columns - 35; x++) pixel(x, base + y, color);
  }
  const scaleStep = 10 * Math.ceil(12 * 14 / (scaleHeight - 1));
  for (let tick = 0; tick <= 120; tick += scaleStep) {
    const level = tick + maximum - 120;
    text(level >= 0 ? `+${level}` : String(level), columns - 34,
      base + Math.round(tick / 120 * (scaleHeight - 1)) + 5, 2);
  }
}
