import {parse, serialize, type DefaultTreeAdapterMap} from "parse5";

/** Carry HTML escapement through Pandoc's bounded Span style serializer. */
export function htmlOdtScripts(html: Uint8Array, signal: AbortSignal): Uint8Array {
  signal.throwIfAborted();
  const document = parse(new TextDecoder().decode(html));
  const stack: DefaultTreeAdapterMap["node"][] = [document];
  let changed = false;
  while (stack.length) {
    signal.throwIfAborted();
    const node = stack.pop()!;
    if ("tagName" in node && (node.tagName === "sup" || node.tagName === "sub")) {
      const position = `-soffice-text-position:${node.tagName === "sup" ? 33 : -8}% 80%`;
      const style = node.attrs.find(attribute => attribute.name === "style");
      if (style) style.value += `;${position}`;
      else node.attrs.push({name: "style", value: position});
      // Keep the semantic fallback for dependency versions without the scoped property.
      changed = true;
    }
    if ("childNodes" in node) for (const child of node.childNodes) stack.push(child);
  }
  return changed ? new TextEncoder().encode(serialize(document)) : html;
}
