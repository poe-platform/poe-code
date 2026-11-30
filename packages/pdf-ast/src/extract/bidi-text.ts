import createBidi, { type Bidi } from "bidi-js";

const bidi = (createBidi as unknown as () => Bidi)();

/** Strong characters choose the page direction; numbers do not vote. */
export function textDirectionBalance(text: string): number {
  let balance = 0;
  for (const character of text) {
    const type = bidi.getBidiCharTypeName(character);
    if (type === "L") balance++;
    else if (type === "R" || type === "AL") balance--;
  }
  return balance;
}

export function hasRightToLeft(text: string): boolean {
  for (const character of text) {
    const type = bidi.getBidiCharTypeName(character);
    if (type === "R" || type === "AL") return true;
  }
  return false;
}

type BidiRequest = number | string | { start: number; end: number; reverse: boolean };
/** PDF text is already in visual order. Walk directional runs in the page's
 * reading direction, keeping Latin and both kinds of digits in forward order.
 * Embedding controls preserve that visual arrangement when text is copied. */
export function* bidiTextOrder(length: number, primaryLR: boolean): Generator<BidiRequest, void, string> {
  const step = primaryLR ? 1 : -1;
  let start = primaryLR ? 0 : length - 1, rtl = !primaryLR;
  if (!primaryLR && length) yield "\u202b";
  for (let position = start; position !== (primaryLR ? length : -1); position += step) {
    const type = bidi.getBidiCharTypeName(yield position);
    const direction = type === "R" || type === "AL" ? true
      : type === "L" || type === "EN" || type === "AN" ? false : rtl;
    if (direction === rtl) continue;
    if (position !== start) {
      if (rtl === primaryLR) yield rtl ? "\u202b" : "\u202a";
      yield { start: Math.min(start, position - step), end: Math.max(start, position - step) + 1, reverse: rtl };
      if (rtl === primaryLR) yield "\u202c";
    }
    start = position; rtl = direction;
  }
  const end = primaryLR ? length : -1;
  if (start !== end) {
    if (rtl === primaryLR) yield rtl ? "\u202b" : "\u202a";
    yield { start: Math.min(start, end - step), end: Math.max(start, end - step) + 1, reverse: rtl };
    if (rtl === primaryLR) yield "\u202c";
  }
  if (!primaryLR && length) yield "\u202c";
}

export function formatBidiText(text: string, primaryLR: boolean): string {
  if (primaryLR && !hasRightToLeft(text)) return text;
  const characters = Array.from(text), order = bidiTextOrder(characters.length, primaryLR);
  let result = "", reply = "";
  for (let next = order.next(); !next.done; next = order.next(reply)) {
    const request = next.value;
    if (typeof request === "number") reply = characters[request]!;
    else if (typeof request === "string") result += request;
    else {
      const run = characters.slice(request.start, request.end);
      result += (request.reverse ? run.reverse() : run).join("");
    }
  }
  return result;
}
