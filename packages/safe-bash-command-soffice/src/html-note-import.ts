import type {DefaultTreeAdapterMap} from "parse5";

type Node = DefaultTreeAdapterMap["node"];
type Element = DefaultTreeAdapterMap["element"];
const attr = (node: Element, name: string) => node.attrs.find(attribute => attribute.name === name)?.value;

/** Bind only Writer's reciprocal note anchors and recognized note sections. */
export function htmlNoteElements(document: Node, kinds: readonly ("footnote" | "endnote")[] = ["footnote"]): {references: Map<Node, {id: number; kind: "footnote" | "endnote"; body: Element}>; bodies: Set<Node>} {
  const sections = new Map<string, Element>(), symbols = new Map<string, {node: Element; section: Element; kind: "footnote" | "endnote"}>(), anchors: {node: Element; kind: "footnote" | "endnote"}[] = [];
  const stack: {node: Node; section?: Element | undefined}[] = [{node: document}];
  while (stack.length) {
    const entry = stack.pop()!, {node} = entry;
    let section = entry.section;
    if ("tagName" in node) {
      if (["head", "script", "style", "template"].includes(node.tagName)) continue;
      const id = attr(node, "id");
      if (node.tagName === "div" && id && kinds.some(kind => id.startsWith(`sd${kind}`))) {
        sections.set(id, node); section = node;
      }
      if (node.tagName === "a") {
        const name = attr(node, "name"), className = attr(node, "class")?.toLowerCase().split("-")[0];
        for (const kind of kinds) {
          if (className === `sd${kind}anc` && !section) anchors.push({node, kind});
          if (className === `sd${kind}sym` && name && section) symbols.set(name, {node, section, kind});
        }
      }
    }
    if ("childNodes" in node) for (let index = node.childNodes.length - 1; index >= 0; index--) stack.push({node: node.childNodes[index]!, section});
  }
  const references = new Map<Node, {id: number; kind: "footnote" | "endnote"; body: Element}>(), bodies = new Set<Node>();
  for (const {node: anchor, kind} of anchors) {
    const href = attr(anchor, "href"), name = attr(anchor, "name");
    if (!href?.startsWith(`#sd${kind}`) || !href.endsWith("sym") || !name) continue;
    const body = sections.get(href.slice(1, -3)), symbol = symbols.get(href.slice(1));
    if (!body || symbol?.section !== body || symbol.kind !== kind || attr(symbol.node, "href") !== `#${name}` || bodies.has(body)) continue;
    references.set(anchor, {id: references.size + 1, kind, body});
    bodies.add(body);
    symbol.node.childNodes = [];
  }
  return {references, bodies};
}
