import { yieldTurn } from "safe-bash-contracts/yield";

// DiffPDF 2.1.3.1 generic.hpp: canonicalizedCharacter. The caller has already
// admitted these comparison-owned tokens and releases them with page memory.
export async function canonicalizeText(tokens: string[], signal: AbortSignal): Promise<void> {
  let scanned = 0;
  for (let token = 0; token < tokens.length; token++) {
    const text = tokens[token]!;
    let normalized = "", start = 0;
    for (let index = 0; index < text.length; index++) {
      let replacement: string | undefined;
      switch (text.charCodeAt(index)) {
        case 0x00ad: case 0x2010: case 0x2011: case 0x2043: replacement = "-"; break;
        case 0x0093: replacement = "\u201c"; break;
        case 0x0094: replacement = "\u201d"; break;
      }
      if (replacement !== undefined) {
        normalized += text.slice(start, index) + replacement;
        start = index + 1;
      }
      if (++scanned % 4096 === 0) await yieldTurn(signal);
    }
    if (start) tokens[token] = normalized + text.slice(start);
  }
  signal.throwIfAborted();
}
