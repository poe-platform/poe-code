/** LibreOffice uses 80% capitals for lowercase letters, preserving capitals and punctuation. */
export function* docxSmallCaps(value: string, size: number, turkishCase = false): Generator<{text: string; size: number}> {
  let text = "", currentSize = size;
  for (const character of value) {
    const upper = turkishCase ? character.toLocaleUpperCase("tr") : character.toUpperCase(), nextSize = upper === character ? size : size * 0.8;
    if (text && (nextSize !== currentSize || text.length >= 4096)) {
      yield {text, size: currentSize}; text = "";
    }
    text += upper; currentSize = nextSize;
  }
  if (text) yield {text, size: currentSize};
}
