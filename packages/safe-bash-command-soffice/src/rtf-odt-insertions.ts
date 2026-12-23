import {parseXml, type XmlElement} from "@poe-code/safe-fs/xml";
import type {DocBlock} from "./html.js";
import {escapeHtmlText as escape} from "./html-escape.js";
import type {RtfInsertion} from "./rtf-insertions.js";

/** Preserve revision identities independently of the HTML writer's text styles. */
export function rtfOdtInsertions(parts: Map<string, Uint8Array>, blocks: readonly DocBlock[], signal: AbortSignal): void {
  const paragraphs = blocks.filter(block => block.kind === "paragraph" || block.kind === "heading");
  if (!paragraphs.some(block => block.styles?.some(style => style.insertion))) return;
  const root = parseXml(new TextDecoder().decode(parts.get("content.xml")), {retainContent: true});
  const nodes: XmlElement[] = [], pending = [root];
  while (pending.length) {
    const node = pending.pop()!;
    if (node.name === "text:p" || node.name === "text:h") nodes.push(node);
    else if (node.name !== "text:note" && node.name !== "draw:frame") pending.push(...[...node.children].reverse());
  }
  if (nodes.length !== paragraphs.length) throw new Error("RTF ODT insertion paragraph mismatch");
  const records = new Map<number, RtfInsertion>(), replacements = new Map<XmlElement, string>();
  const tag = (node: XmlElement, content: string) => `<${node.name}${node.attributes.map(a => ` ${a.name}="${escape(a.value)}"`).join("")}>${content}</${node.name}>`;
  const serialize = (node: XmlElement): string => replacements.get(node) ?? tag(node, node.content.map(c => c.kind === "element" ? serialize(c) : c.kind === "text" || c.kind === "cdata" ? escape(c.text) : "").join(""));
  let active: RtfInsertion | undefined;
  for (const [index, paragraph] of paragraphs.entries()) {
    const marks: {offset: number; xml: string}[] = [];
    const change = (next: RtfInsertion | undefined, offset: number) => {
      if (active?.id === next?.id) return;
      if (active) marks.push({offset, xml: `<text:change-end text:change-id="rtf${active.id}"/>`});
      active = next;
      if (active) {
        records.set(active.id, active);
        marks.push({offset, xml: `<text:change-start text:change-id="rtf${active.id}"/>`});
      }
    };
    for (const style of paragraph.styles ?? []) change(style.insertion, style.start);
    if (active?.id !== paragraphs[index + 1]?.styles?.[0]?.insertion?.id) change(undefined, paragraph.text?.length ?? 0);
    if (!marks.length) continue;
    let cursor = 0, offset = 0;
    const boundaries = () => {
      let value = "";
      while (marks[cursor]?.offset === offset) value += marks[cursor++]!.xml;
      return value;
    };
    const text = (value: string) => {
      let result = boundaries();
      for (const character of value) {
        signal.throwIfAborted();
        result += character === " " ? "<text:s/>" : escape(character);
        offset += character.length; result += boundaries();
      }
      return result;
    };
    const inline = (node: XmlElement): string => {
      if (node.name === "text:s") return text(" ".repeat(Number(node.attributes.find(a => a.name === "text:c")?.value ?? 1)));
      if (node.name === "text:tab" || node.name === "text:line-break" || node.name === "text:note" || node.name === "draw:frame") {
        const before = boundaries(); offset++; return before + serialize(node) + boundaries();
      }
      return tag(node, node.content.map(c => c.kind === "element" ? inline(c) : c.kind === "text" || c.kind === "cdata" ? text(c.text) : "").join(""));
    };
    const node = nodes[index]!;
    const content = boundaries() + node.content.map(c => c.kind === "element" ? inline(c) : c.kind === "text" || c.kind === "cdata" ? text(c.text) : "").join("") + boundaries();
    if (cursor !== marks.length) throw new Error("RTF ODT insertion offset mismatch");
    replacements.set(node, tag(node, content));
  }
  const findBody = (node: XmlElement): XmlElement | undefined => node.name === "office:text" ? node : node.children.map(findBody).find(Boolean);
  const body = findBody(root)!;
  const regions = [...records.values()].map(record => `<text:changed-region text:id="rtf${record.id}"><text:insertion><office:change-info xmlns:dc="http://purl.org/dc/elements/1.1/"><dc:creator>${escape(record.author)}</dc:creator>${record.date ? `<dc:date>${record.date.slice(0, -1)}</dc:date>` : ""}</office:change-info></text:insertion></text:changed-region>`).join("");
  replacements.set(body, tag(body, `<text:tracked-changes>${regions}</text:tracked-changes>` + body.content.map(c => c.kind === "element" ? serialize(c) : c.kind === "text" ? escape(c.text) : "").join("")));
  parts.set("content.xml", new TextEncoder().encode(`<?xml version="1.0" encoding="UTF-8"?>${serialize(root)}`));
}
