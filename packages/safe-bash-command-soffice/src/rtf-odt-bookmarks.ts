import type {XmlElement} from "@poe-code/safe-fs/xml";
import type {DocBlock} from "./html.js";
import {escapeHtmlText as escape} from "./html-escape.js";

/** Insert range boundaries into the already styled paragraph without changing its text. */
export function rtfOdtBookmarks(root: XmlElement, marks: NonNullable<DocBlock["bookmarks"]>, signal: AbortSignal): string {
  let cursor = 0, offset = 0;
  const tag = (node: XmlElement, content: string) => `<${node.name}${node.attributes.map(a => ` ${a.name}="${escape(a.value)}"`).join("")}>${content}</${node.name}>`;
  const plain = (node: XmlElement): string => tag(node, node.content.map(part => part.kind === "element" ? plain(part) : part.kind === "text" || part.kind === "cdata" ? escape(part.text) : "").join(""));
  const boundaries = () => {
    let result = "";
    while (cursor < marks.length && marks[cursor]!.offset === offset) {
      const mark = marks[cursor++]!;
      const name = escape(mark.name).replaceAll("\n", "&#10;").replaceAll("\r", "&#13;").replaceAll("\t", "&#9;");
      const next = marks[cursor];
      if (mark.start && next && !next.start && next.name === mark.name && next.offset === offset) {
        result += `<text:bookmark text:name="${name}"/>`; cursor++;
      } else result += `<text:bookmark-${mark.start ? "start" : "end"} text:name="${name}"/>`;
    }
    return result;
  };
  const text = (value: string) => {
    const escaped = (value: string) => escape(value).replaceAll(" ", "<text:s/>").replaceAll("\t", "<text:tab/>").replaceAll("\n", "<text:line-break/>");
    let result = "", start = 0;
    const end = offset + value.length;
    while (cursor < marks.length && marks[cursor]!.offset <= end) {
      signal.throwIfAborted();
      const length = marks[cursor]!.offset - offset;
      if (length < 0) throw new Error("RTF ODT bookmark offset mismatch");
      result += escaped(value.slice(start, start + length)); start += length; offset += length;
      result += boundaries();
    }
    offset = end;
    return result + escaped(value.slice(start));
  };
  const inline = (node: XmlElement): string => {
    signal.throwIfAborted();
    // Replace the HTML bridge anchor with the retained point or range boundary.
    if (node.name === "text:bookmark" && marks.some(mark => mark.name === node.attributes.find(a => a.name === "text:name")?.value)) return "";
    if (node.name === "text:s") return text(" ".repeat(Number(node.attributes.find(a => a.name === "text:c")?.value ?? 1)));
    if (node.name === "text:tab") return text("\t");
    if (node.name === "text:line-break") return text("\n");
    if (node.name === "text:note" || node.name === "draw:frame") {const before = boundaries(); offset++; return before + plain(node);}
    return tag(node, node.content.map(part => part.kind === "element" ? inline(part) : part.kind === "text" || part.kind === "cdata" ? text(part.text) : "").join(""));
  };
  let content = boundaries();
  content += root.content.map(part => part.kind === "element" ? inline(part) : part.kind === "text" || part.kind === "cdata" ? text(part.text) : "").join("");
  content += boundaries();
  if (cursor !== marks.length) throw new Error("RTF ODT bookmark paragraph mismatch");
  return tag(root, content);
}
