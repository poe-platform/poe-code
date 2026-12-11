// Named-font codes verified against Pandoc 3.14. These are glyph mappings,
// not Unicode private-use characters; unlisted mappings remain unsupported.
const symbols: ReadonlyMap<string, ReadonlyMap<string, string>> = new Map([
  ["Symbol", new Map([["B1", "±"], ["61", "α"]])],
  ["Wingdings", new Map([["FC", "✔"]])]
]);

/** Decode an admitted w:sym code, including Word's F000 symbol-font offset. */
export function wordSymbolText(font: string | undefined, char: string | undefined): string | undefined {
  if (font === undefined || char?.length !== 4) return undefined;
  const code = char.toUpperCase();
  if (!code.startsWith("F0") && !code.startsWith("00")) return undefined;
  return symbols.get(font)?.get(code.slice(2));
}
