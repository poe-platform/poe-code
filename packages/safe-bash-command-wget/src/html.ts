import { parse, serializeOuter, defaultTreeAdapter, type DefaultTreeAdapterMap } from "parse5";

function contentCharset(contentType: string): string | undefined {
  return /(?:^|;)\s*charset\s*=\s*(?:"([^"]*)"|'([^']*)'|([^;\s]*))/i.exec(contentType)?.slice(1).find(value => value !== undefined);
}

export function decodeHtml(bytes: Uint8Array, contentType: string): string {
  const decoder = (label: string | undefined): TextDecoder | undefined => {
    if (!label) return undefined;
    try { return new TextDecoder(label); } catch { return undefined; }
  };
  const http = decoder(contentCharset(contentType));
  if (http) return http.decode(bytes);
  // A byte-order mark is authoritative when no HTTP charset is supplied.
  if (bytes[0] === 0xff && bytes[1] === 0xfe) return new TextDecoder("utf-16le").decode(bytes);
  if (bytes[0] === 0xfe && bytes[1] === 0xff) return new TextDecoder("utf-16be").decode(bytes);
  if (bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf) return new TextDecoder().decode(bytes);
  // HTML's encoding declaration belongs in the first 1024 bytes. Use the HTML
  // parser so comments, script text and attribute order cannot spoof metadata.
  const nodes: DefaultTreeAdapterMap["node"][] = [parse(new TextDecoder().decode(bytes.subarray(0, 1024)))];
  while (nodes.length) {
    const node = nodes.pop()!;
    if ("childNodes" in node) for (let i = node.childNodes.length - 1; i >= 0; i--) nodes.push(node.childNodes[i]!);
    if (!("tagName" in node) || node.tagName !== "meta") continue;
    const charset = node.attrs.find(attr => attr.name === "charset")?.value;
    const content = node.attrs.find(attr => attr.name === "http-equiv")?.value.toLowerCase() === "content-type"
      ? node.attrs.find(attr => attr.name === "content")?.value : undefined;
    const declared = decoder(charset ?? (content === undefined ? undefined : contentCharset(content)));
    if (declared) return declared.decode(bytes);
  }
  return new TextDecoder().decode(bytes);
}

export function renderHtml(document: DefaultTreeAdapterMap["document"]): string {
  type Node = DefaultTreeAdapterMap["childNode"];
  const stack = [{ children: document.childNodes, index: 0, close: "" }];
  const pieces: string[] = [];
  let result = "";
  let children: Node[] = [];
  const treeAdapter = { ...defaultTreeAdapter, getChildNodes(parent: DefaultTreeAdapterMap["parentNode"]) {
    children = parent.childNodes;
    return [];
  } };
  while (stack.length) {
    const frame = stack[stack.length - 1]!;
    const node = frame.children[frame.index++];
    if (!node) {
      pieces.push(frame.close);
      stack.pop();
    } else if ("tagName" in node && (node.childNodes.length || "content" in node)) {
      children = [];
      const shell = serializeOuter(node, { treeAdapter });
      if (children.length) {
        // parse5 emits </tagName> whenever it asks for an element's children,
        // including template contents and foreign elements. Keep this contract
        // covered against the pinned serializer when upgrading parse5.
        const end = shell.length - node.tagName.length - 3;
        pieces.push(shell.slice(0, end));
        stack.push({ children, index: 0, close: shell.slice(end) });
      } else pieces.push(shell);
    } else pieces.push(serializeOuter(node));
    if (pieces.length === 1024) { result += pieces.join(""); pieces.length = 0; }
  }
  return result + pieces.join("");
}
