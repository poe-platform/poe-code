import type {PagedStorage} from "@poe-code/safe-fs/storage";
import type {RetainedTextBlocks, RetainedTextSnapshot} from "./retained-blocks.js";
import type {SofficeSnapshot} from "./retained-input.js";
import {RetainedSpans} from "./retained-spans.js";

/** Serialize the existing retained comment model without buffering whole comments. */
export async function retainDocxCommentPart(storage: PagedStorage, text: RetainedTextBlocks, snapshot: RetainedTextSnapshot, signal: AbortSignal) {
  if (!text.commentMarks) return undefined;
  const parts = new RetainedSpans(storage, signal), encoder = new TextEncoder();
  const append = async (value: string) => {
    const bytes = encoder.encode(value);
    await parts.add({position: await storage.append(bytes), size: bytes.length});
  };
  const escaped = async (span: SofficeSnapshot, body = false) => {
    const decoder = new TextDecoder();
    for (let offset = 0; offset < span.size; offset += 1024) {
      signal.throwIfAborted();
      const value = decoder.decode(await storage.read(span.position + offset, Math.min(1024, span.size - offset)), {stream: offset + 1024 < span.size})
        .replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;").replaceAll('"', "&quot;");
      await append(body ? value.replaceAll("\n", '</w:t><w:br/><w:t xml:space="preserve">').replaceAll("\t", '</w:t><w:tab/><w:t xml:space="preserve">')
        : value.replaceAll("\n", "&#10;").replaceAll("\r", "&#13;").replaceAll("\t", "&#9;"));
    }
  };
  for (let block = 0; block < snapshot.count; block++) for await (const mark of text.commentMarks(snapshot, block)) {
    signal.throwIfAborted();
    if (mark.kind === "start") continue;
    if (!parts.count) await append('<w:comments xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">');
    await append(`<w:comment w:id="${mark.id}" w:author="`); await escaped(mark.author);
    await append('" w:initials="'); await escaped(mark.initials); await append('"');
    if (mark.date.size) {await append(' w:date="'); await escaped(mark.date); await append('"');}
    await append(">");
    for (let offset = 0; offset < mark.paragraphs.size; offset += 16) {
      signal.throwIfAborted();
      const bytes = await storage.read(mark.paragraphs.position + offset, 16), view = new DataView(bytes.buffer, bytes.byteOffset, 16);
      await append('<w:p><w:r><w:t xml:space="preserve">');
      await escaped({position: view.getFloat64(0), size: view.getFloat64(8)}, true);
      await append("</w:t></w:r></w:p>");
    }
    await append("</w:comment>");
  }
  if (!parts.count) return undefined;
  await append("</w:comments>");
  return parts.finish();
}
