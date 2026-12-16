export function parseStrictIntArg(raw: string | undefined): number | undefined {
  if (!raw || raw.length === 0) return undefined;
  let start = 0;
  if (raw[0] === "-" || raw[0] === "+") {
    if (raw.length === 1) return undefined;
    start = 1;
  }
  for (let i = start; i < raw.length; i++) {
    const c = raw.charCodeAt(i);
    if (c < 0x30 || c > 0x39) return undefined;
  }
  const val = Number.parseInt(raw, 10);
  return Number.isSafeInteger(val) ? val : undefined;
}
