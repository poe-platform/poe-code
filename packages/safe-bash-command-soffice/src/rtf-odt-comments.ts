import {createMemoryFuseFileSystem} from "@poe-code/safe-fs/core";
import {PagedStorage} from "@poe-code/safe-fs/storage";
import {parseXml, type XmlElement} from "@poe-code/safe-fs/xml";
import {yieldTurn} from "safe-bash-contracts/yield";
import {RetainedRtfText} from "./retained-rtf.js";
import type {RetainedCommentMark} from "./retained-docx-comments.js";
import type {SofficeSnapshot} from "./retained-input.js";

const escape = (value: string) => value.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;").replaceAll('"', "&quot;").replaceAll("\r", "&#13;");
const text = (value: string) => escape(value).replaceAll(" ", "<text:s/>").replaceAll("\t", "<text:tab/>").replaceAll("\n", "<text:line-break/>");
const tag = (node: XmlElement, body: string) => `<${node.name}${node.attributes.map(attribute => ` ${attribute.name}="${escape(attribute.value)}"`).join("")}>${body}</${node.name}>`;

/** Add editable comments to the existing ODT layout using the shared RTF import. */
export async function rtfOdtComments(parts: Map<string, Uint8Array>, source: Uint8Array, signal: AbortSignal): Promise<void> {
  const fs = createMemoryFuseFileSystem(), storage = new PagedStorage({fs, cwd: "/", env: {}, signal});
  try {
    const position = await storage.append(source), document = new RetainedRtfText(storage, signal);
    const snapshot = await document.retain(position, source.length, false, false, true);
    const encoder = new TextEncoder(), decoder = new TextDecoder();
    const root = parseXml(decoder.decode(parts.get("content.xml")), {retainContent: true});
    const replacements = new Map<XmlElement, string>();
    const serialize = (node: XmlElement): string => replacements.get(node) ?? tag(node, node.content.map(part => part.kind === "element" ? serialize(part) : part.kind === "text" || part.kind === "cdata" ? escape(part.text) : "").join(""));
    const paragraphs: XmlElement[] = [];
    const collect = (node: XmlElement) => {
      if (node.name === "text:p" || node.name === "text:h") paragraphs.push(node);
      else if (node.name !== "text:note" && node.name !== "draw:frame") for (const child of node.children) collect(child);
    };
    collect(root);
    const value = async (span: SofficeSnapshot, body = false) => {
      const decoder = new TextDecoder("utf-8", {ignoreBOM: true});
      let result = "";
      for (let offset = 0; offset < span.size; offset += 4096) {
        await yieldTurn(signal);
        const bytes = await storage.read(span.position + offset, Math.min(4096, span.size - offset));
        result += (body ? text : escape)(decoder.decode(bytes, {stream: true}));
      }
      return result + (body ? text : escape)(decoder.decode());
    };
    const annotation = async (mark: RetainedCommentMark) => {
      if (mark.kind === "end") return `<office:annotation-end office:name="Comment${mark.id}"/>`;
      let result = `<office:annotation xmlns:dc="http://purl.org/dc/elements/1.1/"${mark.kind === "start" ? ` office:name="Comment${mark.id}"` : ""}>`;
      if (mark.author.size) result += `<dc:creator>${await value(mark.author)}</dc:creator>`;
      if (mark.date.size) {
        const date = await value(mark.date);
        result += `<dc:date>${date.endsWith("Z") ? date.slice(0, -1) : date}</dc:date>`;
      }
      for (let offset = 0; offset < mark.paragraphs.size; offset += 16) {
        signal.throwIfAborted();
        const bytes = await storage.read(mark.paragraphs.position + offset, 16), view = new DataView(bytes.buffer, bytes.byteOffset, 16);
        result += `<text:p>${await value({position: view.getFloat64(0), size: view.getFloat64(8)}, true)}</text:p>`;
      }
      return result + "</office:annotation>";
    };
    let paragraph = 0;
    for (let block = 0; block < snapshot.count; block++) {
      await yieldTurn(signal);
      if (await document.pageBreak(snapshot, block)) continue;
      const node = paragraphs[paragraph++], marks = document.commentMarks(snapshot, block)[Symbol.asyncIterator]();
      let mark = await marks.next(), offset = 0;
      if (mark.done) continue;
      if (!node) throw new Error("RTF ODT comment paragraph mismatch");
      const insert = async (end = offset) => {
        let result = "";
        while (!mark.done && mark.value.offset <= end) {result += await annotation(mark.value); mark = await marks.next();}
        return result;
      };
      const content = async (input: string) => {
        const bytes = encoder.encode(input), end = offset + bytes.length;
        let result = "", start = 0;
        while (!mark.done && mark.value.offset <= end) {
          const boundary = Math.max(0, mark.value.offset - offset);
          result += text(decoder.decode(bytes.subarray(start, boundary))) + await insert(offset + boundary);
          start = boundary;
        }
        offset = end;
        return result + text(decoder.decode(bytes.subarray(start)));
      };
      const inline = async (node: XmlElement): Promise<string> => {
        signal.throwIfAborted();
        if (node.name === "text:s") return content(" ".repeat(Number(node.attributes.find(attribute => attribute.name === "text:c")?.value ?? 1)));
        if (node.name === "text:tab") return content("\t");
        if (node.name === "text:line-break") return content("\n");
        if (node.name === "text:note" || node.name === "draw:frame") return serialize(node);
        let result = "";
        for (const part of node.content) result += part.kind === "element" ? await inline(part) : part.kind === "text" || part.kind === "cdata" ? await content(part.text) : "";
        return tag(node, result);
      };
      try {
        let result = await insert();
        for (const part of node.content) result += part.kind === "element" ? await inline(part) : part.kind === "text" || part.kind === "cdata" ? await content(part.text) : "";
        result += await insert(Infinity);
        replacements.set(node, tag(node, result));
      } finally {await marks.return?.(undefined);}
    }
    if (replacements.size) parts.set("content.xml", encoder.encode(`<?xml version="1.0" encoding="UTF-8"?>${serialize(root)}`));
  } finally {try {await storage.close();} finally {await fs.destroy();}}
}
