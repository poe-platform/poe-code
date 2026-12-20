import type { XmlElement } from "@poe-code/safe-fs/xml";
import { docxRunSpacing } from "./docx-run-size.js";
import { formatDocxCounter } from "./retained-docx-numbering.js";

/** Buffered counterpart of retained DOCX list numbering for synchronous export. */
export function docxNumbering(root: XmlElement | undefined, styleRoot: XmlElement | undefined) {
  const child = (node: XmlElement | undefined, name: string) => node?.children.find(entry => entry.localName === name);
  const attribute = (node: XmlElement | undefined, name: string) => node?.attributes.find(entry => entry.localName === name && entry.namespace !== "http://www.w3.org/2000/xmlns/")?.value;
  const property = (node: XmlElement | undefined, name: string) => attribute(child(node, name), "val");
  const abstracts = new Map<string, XmlElement>(), instances = new Map<string, XmlElement>(), styles = new Map<string, XmlElement>();
  const counters = new Map<XmlElement, (number | null)[]>();
  const appliedOverrides = new Set<XmlElement>();
  let defaultStyle: XmlElement | undefined;
  for (const element of root?.children ?? []) {
    const abstract = element.localName === "abstractNum";
    if (!abstract && element.localName !== "num") continue;
    const id = attribute(element, abstract ? "abstractNumId" : "numId");
    if (id !== undefined) (abstract ? abstracts : instances).set(id, element);
  }
  for (const style of styleRoot?.children ?? []) {
    if (style.localName !== "style" || attribute(style, "type") !== "paragraph") continue;
    const id = attribute(style, "styleId");
    if (id === undefined) continue;
    styles.set(id, style);
    if (["1", "true", "on"].includes(attribute(style, "default") ?? "")) defaultStyle = style;
  }
  return (paragraph: XmlElement): {marker: string; suffix: string; definition: XmlElement; characterSpacing: number | undefined; decimalListId: string | undefined} | undefined => {
    let id: string | undefined, levelValue: string | undefined;
    const inherit = (element: XmlElement) => {
      const properties = child(child(element, "pPr"), "numPr");
      id ??= property(properties, "numId");
      levelValue ??= property(properties, "ilvl");
    };
    inherit(paragraph);
    const selector = property(child(paragraph, "pPr"), "pStyle");
    let style = selector === undefined ? defaultStyle : styles.get(selector);
    for (let visited = 0; style; visited++) {
      if (visited >= styles.size) throw new Error("Invalid DOCX style inheritance cycle");
      inherit(style);
      style = styles.get(property(style, "basedOn") ?? "");
    }
    if (!id || id === "0") return undefined;
    const instance = instances.get(id), level = Number(levelValue ?? "0");
    if (!instance || !Number.isInteger(level) || level < 0 || level > 8) return undefined;
    const definitions: (XmlElement | undefined)[] = new Array(9), starts: (string | undefined)[] = new Array(9);
    for (const override of instance.children.filter(entry => entry.localName === "lvlOverride")) {
      const index = Number(attribute(override, "ilvl"));
      if (!Number.isInteger(index) || index < 0 || index > 8) continue;
      starts[index] = property(override, "startOverride");
      definitions[index] = child(override, "lvl");
    }
    let abstractDefinition: XmlElement | undefined;
    const abstract = abstracts.get(property(instance, "abstractNumId") ?? "");
    for (const definition of abstract?.children ?? []) {
      if (definition.localName !== "lvl") continue;
      const index = Number(attribute(definition, "ilvl"));
      if (index === level) abstractDefinition = definition;
      if (Number.isInteger(index) && index >= 0 && index <= 8) definitions[index] ??= definition;
    }
    let definition = definitions[level];
    if (!definition) return undefined;
    const start = Number(starts[level] ?? property(definition, "start") ?? "0");
    if (!Number.isSafeInteger(start)) return undefined;
    const key = abstract ?? instance, counts = counters.get(key) ?? [];
    const restart = starts[level] !== undefined && !appliedOverrides.has(instance);
    counts[level] = restart || counts[level] == null ? start : counts[level]! + 1;
    if (restart) appliedOverrides.add(instance);
    counts.length = level + 1;
    // Skipped ancestors already count at their start; a later explicit item advances them.
    for (let index = 0; index < level; index++) counts[index] ??= Number(starts[index] ?? property(definitions[index], "start") ?? "0");
    counters.set(key, counts);
    const format = property(definition, "numFmt"), ordered = format !== "bullet" && format !== "none";
    const legal = child(definition, "isLgl");
    const isLegal = legal && ["", "1", "true", "on"].includes(attribute(legal, "val") ?? "");
    let marker = property(definition, "lvlText") || (ordered ? `%${level + 1}.` : "•");
    if (ordered) for (let index = 0; index <= 8; index++) {
      const placeholder = `%${index + 1}`;
      if (!marker.includes(placeholder)) continue;
      const referenced = definitions[index], value = counts[index] ?? Number(starts[index] ?? property(referenced, "start") ?? "0");
      marker = marker.replaceAll(placeholder, formatDocxCounter(value, isLegal ? "decimal" : property(referenced, "numFmt") ?? ""));
    }
    const suffix = property(definition, "suff");
    // Writer retains the abstract level's character spacing across instance overrides.
    const abstractProperties = child(abstractDefinition ?? definition, "rPr");
    const spacing = property(abstractProperties, "spacing");
    const properties = child(definition, "rPr");
    const underline = child(properties, "u"), abstractUnderline = child(abstractProperties, "u");
    // Recorded single/none underline ownership follows the abstract character style.
    // Keep other decorations and every instance numbering property as authored.
    if (abstractDefinition && abstractDefinition !== definition && (underline || abstractUnderline)
      && [undefined, "none", "single"].includes(attribute(underline, "val"))
      && [undefined, "none", "single"].includes(attribute(abstractUnderline, "val"))) {
      const resolvedProperties = {...(properties ?? abstractProperties!), children: [
        ...(properties?.children.filter(entry => entry.localName !== "u") ?? []), ...(abstractUnderline ? [abstractUnderline] : [])
      ]};
      definition = {...definition, children: [...definition.children.filter(entry => entry.localName !== "rPr"), resolvedProperties]};
    }
    const decimalListId = level === 0 && start === 1 && format === "decimal" && property(definition, "lvlText") === "%1."
      && (suffix === undefined || suffix === "tab") && [undefined, "left"].includes(property(definition, "lvlJc")) ? id : undefined;
    return {decimalListId, characterSpacing: spacing === undefined ? undefined : docxRunSpacing(spacing), marker: format === "none" ? "" : marker, suffix: suffix === "nothing" ? "" : suffix === "space" ? " " : "\t", definition};
  };
}
