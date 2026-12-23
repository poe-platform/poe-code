import {parseXml, type XmlElement} from "@poe-code/safe-fs/xml";
import {createStoredZipArchive, readZipArchiveEntries} from "@poe-code/office-package/zip-sync";
import type {DocBlock} from "./html.js";
import {escapeHtmlText as escape} from "./html-escape.js";

export type HtmlLanguageChannel = "language" | "languageAsian" | "languageCs";

/** Writer keeps weak characters with the preceding script, across inline scopes. */
export function htmlLanguageChannel(character: string, previous: HtmlLanguageChannel = "language"): HtmlLanguageChannel {
  if (/[\p{Mark}\p{Separator}\p{Punctuation}\p{Symbol}]/u.test(character)) return previous;
  if (/[\p{Script_Extensions=Han}\p{Script_Extensions=Hiragana}\p{Script_Extensions=Katakana}\p{Script_Extensions=Hangul}\p{Script_Extensions=Bopomofo}\p{Script=Yi}]/u.test(character)) return "languageAsian";
  if (/[\p{Script=Arabic}\p{Script=Hebrew}\p{Script=Syriac}\p{Script=Thaana}\p{Script=Devanagari}\p{Script=Bengali}\p{Script=Gurmukhi}\p{Script=Gujarati}\p{Script=Oriya}\p{Script=Tamil}\p{Script=Telugu}\p{Script=Kannada}\p{Script=Malayalam}\p{Script=Sinhala}\p{Script=Thai}\p{Script=Lao}\p{Script=Tibetan}\p{Script=Myanmar}\p{Script=Khmer}]/u.test(character)) return "languageCs";
  return "language";
}

export function htmlLocale(value: string): string | undefined {
  try {return value ? new Intl.Locale(value).toString() : undefined;} catch {return undefined;}
}

/** Add only language properties to the existing editable package. */
export function htmlLanguagePackage(bytes: Uint8Array, blocks: readonly DocBlock[], format: "docx" | "odt", signal: AbortSignal): Uint8Array {
  const paragraphs = blocks.flatMap<{text: string | undefined; styles: DocBlock["styles"]}>(block => block.kind === "table" ? (block.rows ?? []).flatMap((row, r) => row.map((text, c) => ({text, styles: block.cellStyles?.[r]?.[c]}))) : block.text === undefined ? [] : [{text: block.text, styles: block.styles}]);
  if (!paragraphs.some(p => p.styles?.some(s => s.language || s.languageAsian || s.languageCs))) return bytes;
  const parts = readZipArchiveEntries(bytes), path = format === "docx" ? "word/document.xml" : "content.xml";
  const root = parseXml(new TextDecoder().decode(parts.get(path)), {retainContent: true});
  const tag = (node: XmlElement, content: string) => `<${node.name}${node.attributes.map(a => ` ${a.name}="${escape(a.value)}"`).join("")}>${content}</${node.name}>`;
  const replacements = new Map<XmlElement, string>(), formats = new Map<string, string>(), names = new Set<string>();
  const serialize = (node: XmlElement): string => replacements.get(node) ?? tag(node, node.content.map(c => c.kind === "element" ? serialize(c) : c.kind === "text" || c.kind === "cdata" ? escape(c.text) : "").join(""));
  const nodes: XmlElement[] = [], stack = [root];
  while (stack.length) {const node = stack.pop()!; nodes.push(node); if (node.name !== "text:note") stack.push(...node.children.slice().reverse());}
  for (const node of nodes) for (const a of node.attributes) if (a.name === "style:name") names.add(a.value);
  const output = nodes.filter(n => format === "docx" ? n.name === "w:p" : n.name === "text:p" || n.name === "text:h");
  if (output.length !== paragraphs.length) throw new Error("HTML language paragraph mismatch");
  for (const [index, paragraph] of output.entries()) {
    signal.throwIfAborted();
    const source = paragraphs[index]!, styles = source.styles ?? [];
    if (!styles.some(style => style.language || style.languageAsian || style.languageCs)) continue;
    let offset = 0, cursor = 0;
    const styled = (value: string, render: (text: string, properties: string) => string): string => {
      if (source.text?.slice(offset, offset + value.length) !== value) throw new Error("HTML language text mismatch");
      let result = "", start = 0;
      while (start < value.length) {
        signal.throwIfAborted();
        while (styles[cursor] && styles[cursor]!.end <= offset) cursor++;
        const style = styles[cursor], active = style && style.start <= offset ? style : undefined;
        const length = Math.min(value.length - start, (active?.end ?? style?.start ?? Infinity) - offset);
        let properties = "";
        for (const [key, attribute, prefix, suffix] of [["language", "val", "fo:", ""], ["languageAsian", "eastAsia", "style:", "-asian"], ["languageCs", "bidi", "style:", "-complex"]] as const) {
          const value = active?.[key];
          if (!value) continue;
          if (format === "docx") properties += ` w:${attribute}="${escape(value)}"`;
          else {
            const locale = new Intl.Locale(value);
            properties += ` ${prefix}language${suffix}="${locale.language}" ${prefix}country${suffix}="${locale.region ?? "none"}"`;
            if (locale.script) properties += ` ${prefix}script${suffix}="${locale.script}"`;
            if (locale.toString() !== locale.baseName) properties += ` style:rfc-language-tag${suffix}="${escape(value)}"`;
          }
        }
        result += render(value.slice(start, start + length), properties);
        start += length; offset += length;
      }
      return result;
    };
    if (format === "docx") {
      const visit = (node: XmlElement): string => {
        if (node.name !== "w:r") return tag(node, node.content.map(c => c.kind === "element" ? visit(c) : c.kind === "text" ? escape(c.text) : "").join(""));
        const properties = node.children.find(n => n.name === "w:rPr");
        return node.children.filter(n => n !== properties).map(child => child.name === "w:t" ? styled(child.text, (text, language) => {
          const original = properties?.children.filter(n => n.name !== "w:lang").map(serialize).join("") ?? "";
          return tag(node, `<w:rPr>${original}${language ? `<w:lang${language}/>` : properties?.children.filter(n => n.name === "w:lang").map(serialize).join("") ?? ""}</w:rPr><w:t xml:space="preserve">${escape(text)}</w:t>`);
        }) : (() => {
          const value = child.name === "w:footnoteReference" || child.name === "w:endnoteReference" ? "\ufffc" : child.name === "w:br" ? "\n" : child.name === "w:tab" ? "\t" : "";
          if (value && source.text?.slice(offset, offset + 1) !== value) throw new Error("HTML language text mismatch");
          offset += value.length;
          return tag(node, (properties ? serialize(properties) : "") + serialize(child));
        })()).join("");
      };
      replacements.set(paragraph, visit(paragraph));
    } else {
      const text = (value: string, special = false) => styled(value, (text, properties) => {
        const content = special ? escape(text).replaceAll(" ", "<text:s/>").replaceAll("\t", "<text:tab/>").replaceAll("\n", "<text:line-break/>") : escape(text);
        if (!properties) return content;
        let name = formats.get(properties);
        if (!name) {let serial = formats.size; do {name = `HtmlLanguage${++serial}`;} while (names.has(name)); names.add(name); formats.set(properties, name);}
        return `<text:span text:style-name="${name}">${content}</text:span>`;
      });
      const visit = (node: XmlElement): string => {
        if (node.name === "text:note") {offset++; return serialize(node);}
        if (node.name === "text:s") return text(" ".repeat(Number(node.attributes.find(a => a.name === "text:c")?.value ?? 1)), true);
        if (node.name === "text:tab") return text("\t", true);
        if (node.name === "text:line-break") return text("\n", true);
        return tag(node, node.content.map(c => c.kind === "element" ? visit(c) : c.kind === "text" || c.kind === "cdata" ? text(c.text) : "").join(""));
      };
      replacements.set(paragraph, visit(paragraph));
    }
    if (offset !== source.text?.length) throw new Error("HTML language text mismatch");
  }
  if (format === "odt") {
    const automatic = root.children.find(n => n.name === "office:automatic-styles")!;
    replacements.set(automatic, tag(automatic, automatic.children.map(serialize).join("") + [...formats].map(([properties, name]) => `<style:style style:name="${name}" style:family="text"><style:text-properties${properties}/></style:style>`).join("")));
  }
  parts.set(path, new TextEncoder().encode(serialize(root)));
  return createStoredZipArchive(Object.fromEntries(parts));
}
