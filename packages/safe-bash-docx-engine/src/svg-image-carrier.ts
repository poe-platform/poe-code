import type { DocumentBudget } from "./budget.js";
import { documentDialects } from "./dialect.js";
import type { XmlElement } from "./package-xml.js";
import { UnsupportedEditError } from "./xml-write.js";

/** Admit a direct SVG alternate without granting generic edits to opaque extensions. */
export function svgImageAlternate(blip: XmlElement, budget: DocumentBudget): XmlElement {
  const reject = (): never => { throw new UnsupportedEditError("Expected one embedded SVG alternate and its raster fallback."); };
  const list = blip.children[0];
  if (!list || blip.children.length !== 1 || list.namespace !== blip.namespace || list.localName !== "extLst") reject();
  let alternate: XmlElement | undefined;
  for (const extension of list!.children) {
    budget.charge("work", 1);
    if (extension.namespace !== blip.namespace || extension.localName !== "ext" || extension.children.length !== 1) reject();
    const child = extension.children[0]!;
    if (child.namespace === "http://schemas.microsoft.com/office/drawing/2016/SVG/main" && child.localName === "svgBlip") {
      if (alternate) reject();
      alternate = child;
    } else if (child.namespace !== "http://schemas.microsoft.com/office/drawing/2010/main" || child.localName !== "useLocalDpi") reject();
    for (const node of [extension, child]) {
      budget.charge("work", node.attributes.length + node.content.length);
      if (node.content.some(token => (token.kind === "text" || token.kind === "cdata") && token.text.trim())) reject();
      const attributes = node.attributes.filter(value => value.namespace !== "http://www.w3.org/2000/xmlns/");
      const attribute = attributes[0];
      if (attributes.length !== 1 || !attribute || (node === extension
        ? attribute.namespace !== "" || attribute.localName !== "uri"
        : node === alternate
          ? attribute.namespace !== documentDialects.transitional.r || attribute.localName !== "embed" || !attribute.value
          : attribute.namespace !== "" || attribute.localName !== "val" || !["0", "1", "true", "false"].includes(attribute.value))) reject();
    }
    if (child.children.length) reject();
  }
  if (!alternate || list!.attributes.some(value => value.namespace !== "http://www.w3.org/2000/xmlns/")) reject();
  return alternate!;
}
