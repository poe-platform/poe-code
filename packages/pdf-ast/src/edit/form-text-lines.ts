/** Borrow line ranges from the input, retaining only the last word boundary. */
export function* formTextLines(text: string, width: number, advance: (character: string) => number, password: boolean, signal?: AbortSignal): Generator<{ start: number; end: number; width: number }> {
  let start = 0, at = 0, used = 0, space = -1, beforeSpace = 0;
  while (at < text.length) {
    signal?.throwIfAborted();
    const point = password ? 42 : text.codePointAt(at)!;
    const character = String.fromCodePoint(point);
    const next = at + (point > 0xffff ? 2 : 1);
    if (!password && (character === "\r" || character === "\n")) {
      yield { start, end: at, width: used };
      at = character === "\r" && text[next] === "\n" ? next + 1 : next;
      start = at; used = 0; space = -1; continue;
    }
    if (character === " ") { space = at; beforeSpace = used; }
    const glyph = advance(character);
    if (used + glyph > width && at > start) {
      const end = space > start ? space : at;
      yield { start, end, width: space > start ? beforeSpace : used };
      at = space > start ? space + 1 : at;
      start = at; used = 0; space = -1; continue;
    }
    used += glyph; at = next;
  }
  yield { start, end: at, width: used };
}
