import {parseXml, type XmlElement} from "@poe-code/safe-fs/xml";
import {createStoredZipArchive, readZipArchiveEntries} from "@poe-code/office-package/zip-sync";
import type {DocBlock} from "./html.js";
import {escapeHtmlText as escape} from "./html-escape.js";
import type {DocxFontFamily} from "./docx-run-font.js";

export function editableFontFamily(family: DocxFontFamily | undefined): string | undefined {
  return family === "Times-Roman" ? "Times New Roman" : family === "Courier" ? "Courier New"
    : family === "Carlito" ? "Calibri" : family === "Caladea" ? "Cambria" : family === "Helvetica" ? "Arial" : family;
}

/** Retain resolved HTML properties omitted by the selected editable writer. */
export function htmlEditablePackage(bytes: Uint8Array, blocks: readonly DocBlock[], format: "docx" | "odt", signal: AbortSignal): Uint8Array {
  const paragraphs = blocks.flatMap<{text: string | undefined; styles: DocBlock["styles"]; preformatted?: DocBlock["preformatted"]; indent?: DocBlock["indent"]; alignment?: DocBlock["alignment"]; lineSpacing?: DocBlock["lineSpacing"]; spaceBefore?: DocBlock["spaceBefore"]; spaceAfter?: DocBlock["spaceAfter"]; paragraphFill?: DocBlock["paragraphFill"]}>(block => block.kind === "table" ? (block.rows ?? []).flatMap((row, r) => row.map((text, c) => ({text, styles: block.cellStyles?.[r]?.[c]}))) : block.text === undefined ? [] : [{text: block.text, styles: block.styles, preformatted: block.preformatted, indent: block.indent, alignment: block.alignment, lineSpacing: block.lineSpacing, spaceBefore: block.spaceBefore, spaceAfter: block.spaceAfter, paragraphFill: block.paragraphFill}]);
  if (!paragraphs.some(p => format === "odt" && (p.indent?.left || p.indent?.firstLine || p.indent?.right !== undefined || p.alignment || p.lineSpacing || p.spaceBefore !== undefined || p.spaceAfter !== undefined || p.paragraphFill !== undefined) || p.styles?.some(s => s.language || s.languageAsian || s.languageCs || format === "odt" && (p.preformatted || s.fontFamily && s.fontFamily !== "Times-Roman")))) return bytes;
  const parts = readZipArchiveEntries(bytes), path = format === "docx" ? "word/document.xml" : "content.xml";
  const root = parseXml(new TextDecoder().decode(parts.get(path)), {retainContent: true});
  const paragraphStyles = new Map<XmlElement, string>(), paragraphFormats = new Map<string, {name: string; parent: string | undefined; indent: DocBlock["indent"]; alignment: DocBlock["alignment"]; lineSpacing: DocBlock["lineSpacing"]; spaceBefore: DocBlock["spaceBefore"]; spaceAfter: DocBlock["spaceAfter"]; paragraphFill: DocBlock["paragraphFill"]}>();
  const tag = (node: XmlElement, content: string) => `<${node.name}${node.attributes.filter(a => !paragraphStyles.has(node) || a.name !== "text:style-name").map(a => ` ${a.name}="${escape(a.value)}"`).join("")}${paragraphStyles.has(node) ? ` text:style-name="${paragraphStyles.get(node)}"` : ""}>${content}</${node.name}>`;
  const replacements = new Map<XmlElement, string>(), formats = new Map<string, string>(), names = new Set<string>();
  const fonts = new Map<string, string>();
  const serialize = (node: XmlElement): string => replacements.get(node) ?? tag(node, node.content.map(c => c.kind === "element" ? serialize(c) : c.kind === "text" || c.kind === "cdata" ? escape(c.text) : "").join(""));
  const nodes: XmlElement[] = [], stack = [root];
  while (stack.length) {const node = stack.pop()!; nodes.push(node); if (node.name !== "text:note") stack.push(...node.children.slice().reverse());}
  for (const node of nodes) for (const a of node.attributes) if (a.name === "style:name") names.add(a.value);
  const output = nodes.filter(n => format === "docx" ? n.name === "w:p" : n.name === "text:p" || n.name === "text:h");
  if (output.length !== paragraphs.length) throw new Error("HTML editable paragraph mismatch");
  for (const [index, paragraph] of output.entries()) {
    signal.throwIfAborted();
    const source = paragraphs[index]!, styles = source.styles ?? [];
    if (format === "odt" && (source.indent || source.alignment || source.lineSpacing || source.spaceBefore !== undefined || source.spaceAfter !== undefined || source.paragraphFill !== undefined)) {
      const parent = paragraph.attributes.find(a => a.name === "text:style-name")?.value, {indent, alignment, lineSpacing, spaceBefore, spaceAfter, paragraphFill} = source;
      const key = JSON.stringify([parent, indent?.left, indent?.firstLine, indent?.right, alignment, lineSpacing?.rule, lineSpacing?.line, spaceBefore, spaceAfter, paragraphFill]);
      let entry = paragraphFormats.get(key);
      if (!entry) {
        let serial = paragraphFormats.size, name: string;
        do {name = `HtmlParagraph${++serial}`;} while (names.has(name));
        names.add(name);
        entry = {name, parent, indent, alignment, lineSpacing, spaceBefore, spaceAfter, paragraphFill};
        paragraphFormats.set(key, entry);
      }
      paragraphStyles.set(paragraph, entry.name);
    }
    if (!styles.some(style => style.language || style.languageAsian || style.languageCs || format === "odt" && (source.preformatted || style.fontFamily && style.fontFamily !== "Times-Roman"))) continue;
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
        // Pandoc treats PRE as literal code; Writer retains scoped inline ranges.
        if (format === "odt" && source.preformatted && active?.bold !== undefined) properties += ` fo:font-weight="${active.bold ? "bold" : "normal"}"`;
        if (format === "odt" && source.preformatted && active?.italic !== undefined) properties += ` fo:font-style="${active.italic ? "italic" : "normal"}"`;
        if (format === "odt" && source.preformatted && active?.underline !== undefined) properties += ` style:text-underline-style="${active.underline ? "solid" : "none"}"`;
        if (format === "odt" && source.preformatted && active?.strike !== undefined) properties += ` style:text-line-through-style="${active.strike ? "solid" : "none"}" style:text-line-through-type="${active.strike ? "single" : "none"}"`;
        if (format === "odt" && active?.fontFamily && active.fontFamily !== "Times-Roman") {
          const family = editableFontFamily(active.fontFamily)!;
          let name = fonts.get(family);
          if (!name) {let serial = fonts.size; do {name = `HtmlFont${++serial}`;} while (names.has(name)); names.add(name); fonts.set(family, name);}
          properties += ` style:font-name="${name}"`;
        }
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
        const content = render(value.slice(start, start + length), properties);
        result += format === "odt" && source.preformatted && active?.uri
          ? `<text:a xlink:type="simple" xlink:href="${escape(active.uri)}">${content}</text:a>` : content;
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
    const declarations = root.children.find(n => n.name === "office:font-face-decls");
    const faces = [...fonts].map(([family, name]) => `<style:font-face style:name="${name}" svg:font-family="${escape(family)}"/>`).join("");
    if (declarations) replacements.set(declarations, tag(declarations, declarations.children.map(serialize).join("") + faces));
    replacements.set(automatic, (declarations || !faces ? "" : `<office:font-face-decls>${faces}</office:font-face-decls>`) + tag(automatic, automatic.children.map(serialize).join("") + [...formats].map(([properties, name]) => `<style:style style:name="${name}" style:family="text"><style:text-properties${properties}/></style:style>`).join("") + [...paragraphFormats.values()].map(({name, parent, indent, alignment, lineSpacing, spaceBefore, spaceAfter, paragraphFill}) => `<style:style style:name="${name}" style:family="paragraph"${parent ? ` style:parent-style-name="${escape(parent)}"` : ""}><style:paragraph-properties${paragraphFill === undefined ? "" : ` fo:background-color="${paragraphFill ? `#${paragraphFill}` : "transparent"}"`}${spaceBefore === undefined ? "" : ` fo:margin-top="${spaceBefore}pt"`}${spaceAfter === undefined ? "" : ` fo:margin-bottom="${spaceAfter}pt"`}${lineSpacing?.rule === "atLeast" ? ` style:line-height-at-least="${lineSpacing.line / 20}pt"` : lineSpacing?.rule === "auto" ? ` fo:line-height="${lineSpacing.line * 100 / 240}%"` : ""}${indent ? ` fo:margin-left="${indent.left}pt" fo:text-indent="${indent.firstLine}pt"` : ""}${indent?.right === undefined ? "" : ` fo:margin-right="${indent.right}pt"`}${alignment ? ` fo:text-align="${alignment === "both" ? "justify" : alignment}"` : ""}/></style:style>`).join("")));
  }
  parts.set(path, new TextEncoder().encode(serialize(root)));
  return createStoredZipArchive(Object.fromEntries(parts));
}
