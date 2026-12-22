import {defaultTreeAdapter, parse, serialize} from "parse5";
import {htmlNoteElements} from "./html-note-import.js";
import {parseHtmlBlocks, type DocBlock} from "./html.js";

/** Feed Writer's linked notes to the existing semantic HTML-to-ODT writer. */
export function htmlOdtNotes(source: string): {html: Uint8Array; blocks: DocBlock[] | undefined} | undefined {
  const document = parse(source), {references} = htmlNoteElements(document, ["footnote", "endnote"]);
  if (!references.size) return undefined;
  const blocks = [...references.values()].some(note => note.kind === "endnote") ? parseHtmlBlocks(document, false, new Map()) : undefined;
  for (const [reference, {body}] of references) {
    if (!("tagName" in reference)) continue;
    reference.attrs.find(attribute => attribute.name === "href")!.value = `#${body.attrs.find(attribute => attribute.name === "id")!.value}`;
    reference.attrs = reference.attrs.filter(attribute => attribute.name !== "role");
    reference.attrs.push({name: "role", value: "doc-noteref"});
    const section = defaultTreeAdapter.createElement("section", body.namespaceURI, [{name: "role", value: "doc-endnotes"}]);
    const list = defaultTreeAdapter.createElement("ol", body.namespaceURI, []);
    defaultTreeAdapter.insertBefore(body.parentNode!, section, body);
    defaultTreeAdapter.detachNode(body);
    body.tagName = body.nodeName = "li";
    defaultTreeAdapter.appendChild(section, list);
    defaultTreeAdapter.appendChild(list, body);
  }
  return {html: new TextEncoder().encode(serialize(document)), blocks};
}
