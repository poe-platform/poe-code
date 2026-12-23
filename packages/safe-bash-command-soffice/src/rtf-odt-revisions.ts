import {parseXml, type XmlElement} from "@poe-code/safe-fs/xml";
import type {DocBlock} from "./html.js";
import {escapeHtmlText as escape} from "./html-escape.js";
import type {RtfRevision} from "./rtf-revisions.js";

/** Keep deleted content in its change record and a single anchor in the body. */
export function rtfOdtRevisions(parts: Map<string, Uint8Array>, blocks: readonly DocBlock[], signal: AbortSignal, trackRevisions: boolean): void {
  const paragraphs = blocks.filter(block => block.kind === "paragraph" || block.kind === "heading");
  const hasRevisions = paragraphs.some(block => block.styles?.some(style => style.trackedChange));
  if (!trackRevisions && !hasRevisions) return;
  const root = parseXml(new TextDecoder().decode(parts.get("content.xml")), {retainContent: true});
  const nodes: XmlElement[] = [], pending = [root];
  while (pending.length) {
    signal.throwIfAborted();
    const node = pending.pop()!;
    if (node.name === "text:p" || node.name === "text:h") nodes.push(node);
    else if (node.name !== "text:note" && node.name !== "draw:frame") pending.push(...[...node.children].reverse());
  }
  if (hasRevisions && nodes.length !== paragraphs.length) throw new Error("RTF ODT revision paragraph mismatch");
  const records = new Map<number, RtfRevision>(), deleted = new Map<number, string>(), replacements = new Map<XmlElement, string>();
  const tag = (node: XmlElement, content: string) => `<${node.name}${node.attributes.map(a => ` ${a.name}="${escape(a.value)}"`).join("")}>${content}</${node.name}>`;
  const serialize = (node: XmlElement): string => replacements.get(node) ?? tag(node, node.content.map(c => c.kind === "element" ? serialize(c) : c.kind === "text" || c.kind === "cdata" ? escape(c.text) : "").join(""));
  let active: RtfRevision | undefined;
  if (hasRevisions) for (const [index, paragraph] of paragraphs.entries()) {
    let offset = 0, cursor = 0;
    const styles = paragraph.styles ?? [];
    const append = (result: Map<number, string>, owner: number, xml: string) => result.set(owner, (result.get(owner) ?? "") + xml);
    const change = (result: Map<number, string>, next: RtfRevision | undefined) => {
      if (active?.id === next?.id) return;
      if (active?.kind === "insertion") append(result, 0, `<text:change-end text:change-id="rtf${active.id}"/>`);
      active = next;
      if (active) {
        records.set(active.id, active);
        append(result, 0, `<text:${active.kind === "deletion" ? "change" : "change-start"} text:change-id="rtf${active.id}"/>`);
      }
    };
    const boundaries = (result: Map<number, string>) => {
      while (styles[cursor]?.start === offset) change(result, styles[cursor++]!.trackedChange);
    };
    const emit = (result: Map<number, string>, xml: string, length: number) => {
      boundaries(result);
      append(result, active?.kind === "deletion" ? active.id : 0, xml);
      offset += length;
    };
    const text = (result: Map<number, string>, value: string) => {
      for (const character of value) {
        signal.throwIfAborted();
        emit(result, character === " " ? "<text:s/>" : escape(character), character.length);
      }
    };
    const inline = (node: XmlElement): Map<number, string> => {
      const result = new Map<number, string>();
      if (node.name === "text:s") text(result, " ".repeat(Number(node.attributes.find(a => a.name === "text:c")?.value ?? 1)));
      else if (node.name === "text:tab" || node.name === "text:line-break" || node.name === "text:note" || node.name === "draw:frame") emit(result, serialize(node), 1);
      else {
        for (const child of node.content) {
          if (child.kind === "element") for (const [owner, xml] of inline(child)) append(result, owner, xml);
          else if (child.kind === "text" || child.kind === "cdata") text(result, child.text);
        }
        if (node === nodes[index]) {
          boundaries(result);
          if (active?.id !== paragraphs[index + 1]?.styles?.[0]?.trackedChange?.id) change(result, undefined);
        }
        for (const [owner, xml] of result) result.set(owner, tag(node, xml));
      }
      return result;
    };
    const node = nodes[index]!, content = inline(node);
    if (offset !== (paragraph.text?.length ?? 0) || cursor !== styles.length) throw new Error("RTF ODT revision offset mismatch");
    replacements.set(node, content.get(0) ?? tag(node, ""));
    for (const [owner, xml] of content) if (owner) deleted.set(owner, (deleted.get(owner) ?? "") + xml);
  }
  const findBody = (node: XmlElement): XmlElement | undefined => node.name === "office:text" ? node : node.children.map(findBody).find(Boolean);
  const body = findBody(root)!;
  const regions = [...records.values()].map(record => `<text:changed-region text:id="rtf${record.id}"><text:${record.kind}><office:change-info xmlns:dc="http://purl.org/dc/elements/1.1/"><dc:creator>${escape(record.author)}</dc:creator>${record.date ? `<dc:date>${record.date.slice(0, -1)}</dc:date>` : ""}</office:change-info>${deleted.get(record.id) ?? ""}</text:${record.kind}></text:changed-region>`).join("");
  replacements.set(body, tag(body, `<text:tracked-changes text:track-changes="${trackRevisions}">${regions}</text:tracked-changes>` + body.content.map(c => c.kind === "element" ? serialize(c) : c.kind === "text" ? escape(c.text) : "").join("")));
  parts.set("content.xml", new TextEncoder().encode(`<?xml version="1.0" encoding="UTF-8"?>${serialize(root)}`));
}
