import { DecodingMode, EntityDecoder, htmlDecodeTree } from "entities/decode";
import { Builder, type Budget } from "./budget.js";
import { htmlSpace } from "./text.js";

export async function entities(text: string, budget: Budget, attribute = false): Promise<string> {
  // Decoded input still contains whitespace the renderer may discard. Bound
  // this buffer by its source fragment, not by the final Markdown byte limit.
  const result = new Builder(budget, 3 * text.length);
  if (text.length < 4096 && !text.includes("&")) {
    budget.work(text.length);
    result.append(text);
    { const c = budget.checkpoint(); if (c) await c; }
    return result.finish();
  }
  const decoder = new EntityDecoder(htmlDecodeTree, codePoint => result.append(String.fromCodePoint(codePoint)));
  for (let offset = 0; offset < text.length;) {
    if (text.length < 4096) {
      const nextAmp = text.indexOf("&", offset);
      if (nextAmp < 0) {
        budget.work(text.length - offset);
        result.append(text.slice(offset));
        { const c = budget.checkpoint(); if (c) await c; }
        break;
      }
      if (nextAmp > offset) {
        budget.work(nextAmp - offset);
        result.append(text.slice(offset, nextAmp));
        offset = nextAmp;
        { const c = budget.checkpoint(); if (c) await c; }
      }
    }
    budget.work(1);
    const candidateSize = text[offset] === "&" ? Math.min(34, text.length - offset) : 0;
    budget.work(candidateSize);
    const candidate = text.slice(offset, offset + candidateSize);
    let consumed = 0;
    if (candidate) {
      decoder.startEntity(attribute ? DecodingMode.Attribute : DecodingMode.Legacy);
      consumed = decoder.write(candidate, 1);
      // Numeric references have no digit-count limit. Bound each scan and yield
      // while accumulating them, including arbitrarily many leading zeros.
      for (let cursor = offset + candidateSize; consumed < 0 && cursor < text.length;) {
        const continuation = text.slice(cursor, cursor + 32);
        budget.work(continuation.length);
        consumed = decoder.write(continuation, 0);
        cursor += continuation.length;
        { const c = budget.checkpoint(); if (c) await c; }
      }
      if (consumed < 0) consumed = decoder.end();
    }
    if (consumed > 0) {
      offset += consumed;
    } else {
      const character = String.fromCodePoint(text.codePointAt(offset)!);
      result.append(character); offset += character.length;
    }
    { const c = budget.checkpoint(); if (c) await c; }
  }
  return result.finish();
}

export async function escapeText(text: string, budget: Budget, maximum?: number, edges: readonly [boolean, boolean] = [false, false], precedingDigit = false): Promise<string> {
  if (text.length < 4096 && !edges[0] && !edges[1] && !/[\\`*_{}[\]<>!|#+\-&~=.)\x00-\x1f\x7f-\x9f]/u.test(text)) {
    budget.work(text.length);
    const result = new Builder(budget, maximum);
    result.append(text);
    { const c = budget.checkpoint(); if (c) await c; }
    return result.finish();
  }
  const result = new Builder(budget, maximum);
  let offset = 0;
  for (const character of text) {
    budget.work(1);
    const scalar = character.codePointAt(0)!;
    if (scalar < 32 && character !== "\n" && character !== "\t" && character !== "\r" || scalar >= 0x7f && scalar <= 0x9f) result.append("\ufffd");
    else if ((edges[0] && offset === 0 || edges[1] && offset + character.length === text.length) && !htmlSpace(character)) result.append(`&#${scalar};`);
    else result.append("\\`*_{}[]<>!|#+-&~=".includes(character) || ".)".includes(character) && (offset === 0 ? precedingDigit : /[0-9]/u.test(text[offset - 1]!)) ? "\\" + character : character);
    offset += character.length;
    { const c = budget.checkpoint(); if (c) await c; }
  }
  return result.finish();
}

export async function destination(value: string | undefined, image: boolean, budget: Budget): Promise<string | undefined> {
  if (value === undefined) return undefined;
  let first = 0, last = value.length, reference: "none" | "start" | "numeric" | "named" = "none";
  for (let offset = 0; offset < value.length; offset++) {
    budget.work(1);
    const code = value.charCodeAt(offset), character = value[offset]!;
    if (code < 32 || code >= 0x7f && code <= 0x9f || character === "\\") return undefined;
    if (character === "%" && /^(?:0[0-9a-f]|1[0-9a-f]|7f)$/iu.test(value.slice(offset + 1, offset + 3))) return undefined;
    if (character === ";" && (reference === "numeric" || reference === "named")) return undefined;
    if (reference === "numeric") {
      if (/\s/u.test(character)) reference = "none";
    } else if (reference === "start" && character === "#") reference = "numeric";
    else if (reference === "start" && /[A-Za-z]/u.test(character)) reference = "named";
    else if (reference !== "named" || !/[A-Za-z0-9]/u.test(character)) reference = character === "&" ? "start" : "none";
    { const c = budget.checkpoint(); if (c) await c; }
  }
  while (first < last && value[first] === " ") { budget.work(1); first++; { const c = budget.checkpoint(); if (c) await c; } }
  while (last > first && value[last - 1] === " ") { budget.work(1); last--; { const c = budget.checkpoint(); if (c) await c; } }
  budget.work(last - first);
  const text = value.slice(first, last);
  if (!text) return undefined;
  if (text.startsWith("//")) {
    budget.work(text.length);
    try { if (!new URL(`https:${text}`).hostname) return undefined; } catch { return undefined; }
  }
  let boundary = 0;
  while (boundary < text.length && !"/?#".includes(text[boundary]!)) { budget.work(1); boundary++; { const c = budget.checkpoint(); if (c) await c; } }
  budget.work(boundary);
  const prefix = text.slice(0, boundary);
  if (prefix.includes(":")) {
    const scheme = prefix.slice(0, prefix.indexOf(":")).toLowerCase();
    if (scheme !== "http" && scheme !== "https" && (image || scheme !== "mailto")) return undefined;
    if (scheme !== "mailto") {
      budget.work(text.length);
      try { const parsed = new URL(text); if (!parsed.hostname || !/^https?:\/\//iu.test(text)) return undefined; }
      catch { return undefined; }
    }
  }
  const result = new Builder(budget);
  for (const character of text) {
    budget.work(1);
    result.append(/[ <>"'`()[\]{}|]/u.test(character) ? encodeURIComponent(character).replaceAll("'", "%27").replaceAll("(", "%28").replaceAll(")", "%29") : character);
    { const c = budget.checkpoint(); if (c) await c; }
  }
  return result.finish();
}
