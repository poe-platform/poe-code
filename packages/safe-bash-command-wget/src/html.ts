import { serializeOuter, defaultTreeAdapter, type DefaultTreeAdapterMap } from "parse5";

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
