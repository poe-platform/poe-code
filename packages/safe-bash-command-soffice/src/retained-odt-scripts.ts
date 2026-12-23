import type { PagedStorage } from "@poe-code/safe-fs/storage";
import type { SofficeSnapshot } from "./retained-input.js";
import { yieldTurn } from "safe-bash-contracts/yield";

/** Group decoded UTF-8 by script without materializing the retained text. */
export async function* odtScriptSpans(storage: PagedStorage, span: SofficeSnapshot, signal: AbortSignal): AsyncGenerator<SofficeSnapshot & {asian: boolean}> {
  const decoder = new TextDecoder();
  let start = 0, position = 0, asian = false;
  for (let offset = 0; offset < span.size; offset += 16384) {
    await yieldTurn(signal);
    const length = Math.min(16384, span.size - offset);
    const text = decoder.decode(await storage.read(span.position + offset, length), {stream: offset + length < span.size});
    for (const character of text) {
      // Combining marks retain the preceding base's size. Script extensions
      // include shared kana marks and CJK punctuation, not Latin letters/digits.
      const next: boolean = /\p{Mark}/u.test(character) ? asian : /[\p{Script_Extensions=Han}\p{Script_Extensions=Hiragana}\p{Script_Extensions=Katakana}\p{Script_Extensions=Hangul}\p{Script_Extensions=Bopomofo}\p{Script=Yi}]/u.test(character);
      if (position > start && next !== asian) {
        yield {position: span.position + start, size: position - start, asian};
        start = position;
      }
      asian = next;
      const code = character.codePointAt(0)!;
      position += code < 0x80 ? 1 : code < 0x800 ? 2 : code < 0x10000 ? 3 : 4;
    }
  }
  if (position > start) yield {position: span.position + start, size: position - start, asian};
}
