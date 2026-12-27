import { yieldTurn } from "safe-bash-contracts/yield";

function path(value: string): string {
  // GNU Wget compares decoded octets, except encoded slashes remain distinct
  // from path separators (res.c: matches).
  return value.replace(/%[\da-f]{2}/gi, encoded => {
    const byte = parseInt(encoded.slice(1), 16);
    return byte === 47 ? encoded : String.fromCharCode(byte);
  }).replace(/^\//, "");
}

export async function robotsAllowed(text: string, url: URL, signal: AbortSignal): Promise<boolean> {
  const target = path(url.pathname + url.search);
  let applies = false, exact = false, foundExact = false, hasRules = false;
  let wildcardDecision: boolean | undefined, exactDecision: boolean | undefined;
  let lines = 0;
  // Keep the cached policy as text; no second, unbounded collection of rules.
  for (const [line] of text.matchAll(/[^\r\n]+/g)) {
    if (lines++ % 128 === 0) await yieldTurn(signal);
    const content = line.replace(/(^|\s)#.*$/, "").trim();
    const colon = content.indexOf(":");
    if (colon < 0) continue;
    const field = content.slice(0, colon).trim().toLowerCase();
    const value = content.slice(colon + 1).trim();
    if (field === "user-agent") {
      if (hasRules || !applies) {
        exact = value.toLowerCase() === "wget";
        applies = exact || value === "*";
      }
      foundExact ||= exact;
      hasRules = false;
    } else if (field === "allow" || field === "disallow") {
      hasRules = true;
      if (!applies || !target.startsWith(path(value))) continue;
      const allowed = field === "allow" || value === "";
      if (exact) exactDecision ??= allowed;
      else wildcardDecision ??= allowed;
    }
  }
  return (foundExact ? exactDecision : wildcardDecision) ?? true;
}
