/** Automatic script positions shared by cell fonts and character styles.
 * Exact offsets and glyph scales remain in retained ODF styles; report when
 * projecting them onto the automatic-script model would lose information.
 */
export function readOdfScriptPosition(source: string | undefined, charge: (amount?: number) => void,
  losses?: Set<string>): -1 | 0 | 1 | undefined {
  if (source === undefined) return undefined;
  charge(source.length);
  const tokens: string[] = [];
  let token = "";
  for (const character of source.trim()) {
    if (" \t\r\n".includes(character)) {
      if (token) tokens.push(token);
      token = "";
    } else token += character;
  }
  if (token) tokens.push(token);
  const position = tokens[0], size = tokens[1];
  const percentage = position && position.length > 1 && position.endsWith("%") ? Number(position.slice(0, -1)) : NaN;
  const baseline = percentage === 0;
  // The automatic-script model has no independent relative glyph size.
  // Only a neutral baseline or an automatic keyword without a scale is exact.
  const neutral = baseline && (size === undefined || size.endsWith("%") && Number(size.slice(0, -1)) === 100);
  const automatic = ["sub", "super"].includes(position ?? "") && size === undefined;
  if (tokens.length > 2 || !neutral && !automatic) losses?.add(source);
  if (position === "sub") return -1;
  if (position === "super") return 1;
  if (baseline) return 0;
  return undefined;
}
