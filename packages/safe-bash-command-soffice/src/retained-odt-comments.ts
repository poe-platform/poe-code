import type { PagedStorage } from "@poe-code/safe-fs/storage";
import type { OfficeElement, OfficeXml } from "./retained-office-xml.js";
import type { SofficeSnapshot } from "./retained-input.js";
import { yieldTurn } from "safe-bash-contracts/yield";

/** Comment values stream into caller storage; the high style-record flag marks a zero-width anchor. */
export async function retainOdtComment(index: OfficeXml, element: OfficeElement, storage: PagedStorage, signal: AbortSignal, offset: number): Promise<SofficeSnapshot> {
  const record = new Uint8Array(120), view = new DataView(record.buffer);
  record[90] = 128; view.setFloat64(0, offset);
  let paragraphCount = 0;
  for await (const ignoredParagraph of index.elements(element.open + 1, element.end, ["p"], true)) paragraphCount++;
  const paragraphSpans = storage.allocate(paragraphCount * 16);
  view.setFloat64(64, paragraphSpans); view.setFloat64(72, paragraphCount * 16);
  for (const [name, slot] of [["creator", 32], ["date", 48], ["p", 96]] as const) {
    let position = storage.allocate(0), size = 0, paragraphs = 0;
    const append = async (bytes: Uint8Array) => { signal.throwIfAborted(); await storage.append(bytes); size += bytes.length; };
    for await (const part of index.elements(element.open + 1, element.end, [name], true)) {
      if (name === "p" && paragraphs++) await append(Uint8Array.of(10));
      const paragraphStart = size;
      for (let at = part.open + 1; at < part.end; at++) {
        const token = await index.token(at);
        if (token.kind === "text" || token.kind === "cdata") {
          for await (const bytes of index.xml.value(token.range, token.kind === "text")) await append(bytes);
        } else if (token.kind === "start-name") {
          const tag = await index.name(token.range);
          if (tag === "tab" || tag === "line-break") await append(Uint8Array.of(tag === "tab" ? 9 : 10));
          if (tag === "s") {
            let count = 1;
            for await (const spaces of index.elements(at, part.end, ["s"], true)) {
              const range = await index.attribute(spaces, "c");
              if (range) {
                if (range.length > 16) throw new Error("Invalid ODT comment space count");
                let value = "";
                for await (const bytes of index.xml.value(range, true)) value += new TextDecoder().decode(bytes);
                count = Number(value);
                if (!Number.isSafeInteger(count) || count < 1) throw new Error("Invalid ODT comment space count");
              }
              at = spaces.end; break;
            }
            const spaces = new Uint8Array(Math.min(count, 16384)).fill(32);
            for (let used = 0; used < count; used += spaces.length) { await yieldTurn(signal); await append(spaces.subarray(0, Math.min(spaces.length, count - used))); }
          }
        }
      }
      if (name === "p") {
        const bytes = new Uint8Array(16), span = new DataView(bytes.buffer);
        span.setFloat64(0, position + paragraphStart); span.setFloat64(8, size - paragraphStart);
        await storage.write(paragraphSpans + (paragraphs - 1) * 16, bytes);
      }
    }
    if (name === "date" && size && size <= 64) {
      const value = new TextDecoder().decode(await storage.read(position, size));
      const date = new Date(value.endsWith("Z") || value.slice(10).includes("+") || value.slice(10).includes("-") ? value : value + "Z");
      if (Number.isFinite(date.getTime())) {
        const stamp = date.toISOString().slice(0, 19).replaceAll("-", "").replaceAll(":", "").replace("T", "");
        const bytes = new TextEncoder().encode(`D:${stamp}Z`);
        position = await storage.append(bytes); size = bytes.length;
      }
    }
    view.setFloat64(slot, position); view.setFloat64(slot + 8, size);
  }
  return {position: await storage.append(record), size: record.length};
}
