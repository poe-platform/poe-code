import {formatNoteCounter} from "./docx-footnotes.js";
import type {PagedStorage} from "@poe-code/safe-fs/storage";
import type {RetainedXml} from "@poe-code/office-xml";
import {htmlNoteAnchor} from "./html-note.js";
import {escapeHtmlText} from "./html.js";
import {OfficeXml, type OfficeElement} from "./retained-office-xml.js";
import {RetainedSpans} from "./retained-spans.js";
import type {SofficeSnapshot} from "./retained-input.js";

/** Keep nested note paragraphs separate from the paragraph containing the anchor. */
export async function retainOdtHtml(source: RetainedXml, storage: PagedStorage, signal: AbortSignal, title: string): Promise<SofficeSnapshot | undefined> {
  const xml = new OfficeXml(source, storage, signal);
  await xml.retain();
  let hasNote = false;
  for await (const note of xml.elements(0, xml.count, ["note"], true)) {
    const kind = await xml.attribute(note, "note-class");
    let value = "";
    if (kind && kind.length <= 32) for await (const bytes of source.value(kind, true)) value += new TextDecoder().decode(bytes);
    if (value === "footnote" || value === "endnote") {hasNote = true; break;}
  }
  if (!hasNote) return undefined;
  const output = new RetainedSpans(storage, signal), notes = new RetainedSpans(storage, signal);
  const encoder = new TextEncoder();
  const numbers = {footnote: 0, endnote: 0};
  const write = async (target: RetainedSpans, text: string) => {
    if (!text) return;
    const bytes = encoder.encode(text), position = storage.allocate(bytes.length);
    for (let offset = 0; offset < bytes.length; offset += 16384) {
      signal.throwIfAborted();
      await storage.write(position + offset, bytes.subarray(offset, offset + 16384));
    }
    await target.add({position, size: bytes.length});
  };
  const text = async (target: RetainedSpans, first: number, end: number) => {
    for (let index = first; index < end; index++) {
      const token = await xml.token(index);
      if (token.kind !== "text" && token.kind !== "cdata") continue;
      const decoder = new TextDecoder();
      const chunks = token.kind === "cdata" ? source.read(token.range) : source.value(token.range);
      for await (const bytes of chunks) await write(target, escapeHtmlText(decoder.decode(bytes, {stream: true})));
      await write(target, escapeHtmlText(decoder.decode()));
    }
  };
  const inline = async (element: OfficeElement, target: RetainedSpans, inNote = false): Promise<void> => {
    let first = element.open + 1;
    for await (const part of xml.elements(first, element.end, ["note", "s", "tab", "line-break"], true)) {
      await text(target, first, part.first);
      const name = await xml.name(part.name);
      if (name === "note") {
        if (inNote) throw new Error("Unsupported nested ODT note");
        const kind = await xml.attribute(part, "note-class");
        let value = "";
        if (kind && kind.length <= 32) for await (const bytes of source.value(kind, true)) value += new TextDecoder().decode(bytes);
        if (value === "footnote" || value === "endnote") {
          const current = ++numbers[value], label = formatNoteCounter(current, value === "endnote" ? "lowerRoman" : "decimal");
          await write(target, htmlNoteAnchor(value, current, label));
          await write(notes, `<div id="sd${value}${current}">`);
          let paragraphs = 0;
          for await (const body of xml.elements(part.open + 1, part.end, ["note-body"])) {
            for await (const paragraph of xml.elements(body.open + 1, body.end, ["p", "h"], true)) {
              await write(notes, `<p>${paragraphs++ ? "" : htmlNoteAnchor(value, current, label, true)}`);
              await inline(paragraph, notes, true);
              await write(notes, "</p>");
            }
          }
          if (!paragraphs) await write(notes, `<p>${htmlNoteAnchor(value, current, label, true)}</p>`);
          await write(notes, "</div>\n");
        } else await text(target, part.open + 1, part.end);
      } else if (name === "line-break") await write(target, "<br>");
      else if (name === "tab") await write(target, "\t");
      else {
        const count = await xml.attribute(part, "c");
        let value = "";
        if (count) {
          if (count.length > 8) throw new Error("ODF space count exceeds limit");
          for await (const bytes of source.value(count, true)) value += new TextDecoder().decode(bytes);
        }
        const length = count ? Number(value) : 1;
        if (!Number.isSafeInteger(length) || length < 1 || length > 16384) throw new Error("ODF space count exceeds limit");
        await write(target, " ".repeat(length));
      }
      first = part.end + 1;
    }
    await text(target, first, element.end);
  };
  await write(output, `<!DOCTYPE html>\n<html><head><meta charset="utf-8"><title>${escapeHtmlText(title)}</title></head><body>\n`);
  for await (const block of xml.elements(0, xml.count, ["p", "h", "table"], true)) {
    const name = await xml.name(block.name);
    if (name === "table") {
      await write(output, "<table>\n");
      for await (const row of xml.elements(block.open + 1, block.end, ["table-row"])) {
        await write(output, "  <tr>");
        for await (const cell of xml.elements(row.open + 1, row.end, ["table-cell"], true)) {
          await write(output, "<td>"); await inline(cell, output); await write(output, "</td>");
        }
        await write(output, "</tr>\n");
      }
      await write(output, "</table>\n");
    } else {
      const tag = name === "h" ? "h1" : "p";
      await write(output, `<${tag}>`); await inline(block, output); await write(output, `</${tag}>\n`);
    }
  }
  await output.add(await notes.finish());
  await write(output, "</body></html>\n");
  return output.finish();
}
