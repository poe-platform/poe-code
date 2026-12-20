import type { XmlElement } from "@poe-code/xml-ast";
import { yieldTurn } from "safe-bash-contracts/yield";
import { attributes, inheritedStyle, svgStyles } from "./style.js";
import type { SvgRenderOptions } from "./layout.js";

/** Resolve language and user styling once for both vector and raster renderers. */
export async function prepareSvg(root: XmlElement, options: SvgRenderOptions, signal: AbortSignal): Promise<XmlElement> {
  const svgNamespace = "http://www.w3.org/2000/svg";
  if (root.localName !== "svg" || root.namespace !== "" && root.namespace !== svgNamespace) throw new SyntaxError("Expected SVG document");
  // Accept legacy namespace-free documents, but not xmlns="" islands in SVG XML.
  const namespaceFree = root.namespace === "";
  const resolveNamespaces = async (node: XmlElement): Promise<XmlElement> => {
    await yieldTurn(signal);
    const content: XmlElement["content"][number][] = [];
    const children: XmlElement[] = [];
    for (const item of node.content) {
      if (item.kind !== "element") { content.push(item); continue; }
      if (item.namespace !== svgNamespace && !(namespaceFree && item.namespace === "")) continue;
      const child = await resolveNamespaces(item);
      children.push(child); content.push(child);
    }
    const ordinary = node.attributes.filter(attribute => attribute.namespace === "");
    const qualified = node.attributes.filter(attribute => attribute.namespace === "http://www.w3.org/XML/1998/namespace" && attribute.localName === "space");
    const href = node.attributes.find(attribute => attribute.namespace === "http://www.w3.org/1999/xlink" && attribute.localName === "href");
    if (href && !ordinary.some(attribute => attribute.localName === "href")) ordinary.push({ ...href, name: "href", namespace: "" });
    return { ...node, name: node.localName, namespace: svgNamespace, attributes: [...ordinary, ...qualified], children, content };
  };
  root = await resolveNamespaces(root);
  const languages = (options.acceptLanguage ?? "en").split(",").flatMap(entry => {
    const [tag, ...parameters] = entry.trim().split(";");
    if (!tag || tag !== "*" && !tag.split("-").every((part, index) => part.length > 0 && part.length <= 8 && [...part].every(char => index === 0 ? char.toLowerCase() >= "a" && char.toLowerCase() <= "z" : "abcdefghijklmnopqrstuvwxyz0123456789".includes(char.toLowerCase())))) throw new SyntaxError("Invalid accept-language");
    let quality = 1;
    if (parameters.length) {
      const parameter = parameters[0]!.trim();
      const value = parameter.slice(2);
      // HTTP qvalue: 0 or 1, optionally followed by a dot and up to three digits.
      if (parameters.length !== 1 || !parameter.startsWith("q=") || value.length > 5 ||
          value[0] !== "0" && value[0] !== "1" || value.length > 1 && value[1] !== ".") throw new SyntaxError("Invalid accept-language quality");
      for (let index = 2; index < value.length; index++) {
        const digit = value[index]!;
        if (digit < "0" || digit > "9" || value[0] === "1" && digit !== "0") throw new SyntaxError("Invalid accept-language quality");
      }
      quality = Number(value);
    }
    return quality > 0 ? [tag.toLowerCase()] : [];
  });
  const style = svgStyles(root, options.stylesheet);
  let selected: XmlElement | undefined;
  const parents = new Map<XmlElement, XmlElement>();
  const prepare = async (node: XmlElement, inherited: Record<string, string>): Promise<XmlElement> => {
    await yieldTurn(signal);
    const computed = style(node, inherited);
    const children: XmlElement[] = [];
    const content: XmlElement["content"][number][] = [];
    let switched = false;
    for (const item of node.content) {
      if (item.kind !== "element") { content.push(item); continue; }
      if (item.localName === "style") continue;
      const own = attributes(item);
      const matches = !own.systemLanguage || own.systemLanguage.split(",").some(tag => languages.some(language => language === "*" || language === tag.trim().toLowerCase() || language.startsWith(tag.trim().toLowerCase() + "-")));
      if (!matches || node.localName === "switch" && (switched || own.requiredExtensions || own.requiredFeatures)) continue;
      switched = true;
      const child = await prepare(item, inheritedStyle(computed));
      children.push(child); content.push(child);
    }
    const result: XmlElement = { ...node, children, content,
      attributes: Object.entries(computed).filter(([name]) => name !== "style" && name !== "systemLanguage").map(([name, value]) => ({
        ...(node.attributes.find(attribute => attribute.localName === name) ?? { name, localName: name, prefix: "", namespace: "" }), value
      })) };
    for (const child of children) parents.set(child, result);
    if (computed.id === options.exportId) selected = result;
    return result;
  };
  const prepared = await prepare(root, {});
  if (options.exportId === undefined) return prepared;
  if (!selected) throw new SyntaxError(`SVG export ID not found: ${options.exportId}`);
  // Keep other objects as definitions, so references still resolve without painting them.
  for (let child = selected, parent = parents.get(child); parent; child = parent, parent = parents.get(parent)) {
    for (let index = 0; index < parent.children.length; index++) {
      const sibling = parent.children[index]!;
      if (sibling === child || sibling.localName === "defs") continue;
      const definition: XmlElement = { ...sibling, name: "defs", localName: "defs", prefix: "", attributes: [], children: [sibling], content: [sibling] };
      parent.children[index] = definition;
      // content is owned by this preparation, not the parser's retained storage.
      const content = parent.content as XmlElement["content"][number][];
      content[content.indexOf(sibling)] = definition;
    }
  }
  if (attributes(prepared).viewBox) {
    // Measure the selected geometry after the document viewport transform.
    return { ...prepared, attributes: prepared.attributes.filter(attribute => ["width", "height", "xmlns"].includes(attribute.name)), children: [prepared], content: [prepared] };
  }
  return prepared;
}
