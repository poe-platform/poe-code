import {rtfColumns} from "./rtf-columns.js";
import {odtColumnProperties} from "./odt-columns.js";
import {rtfOdtStyle, type RtfStyle} from "./rtf-styles.js";
import {unpackRunBorder} from "./docx-run-border.js";
import type {RetainedParagraphBox} from "./retained-blocks.js";
import {rtfOdtRevisions} from "./rtf-odt-revisions.js";
import {rtfOdtBookmarks} from "./rtf-odt-bookmarks.js";
import {rtfOdtComments} from "./rtf-odt-comments.js";
import {parseXml, type XmlElement} from "@poe-code/safe-fs/xml";
import {createStoredZipArchive, readZipArchiveEntries} from "@poe-code/office-package/zip-sync";
import {docxPageDimension} from "./docx-page-size.js";
import type {DocBlock} from "./html.js";
import type {DocxStories} from "./docx-stories.js";
import {yieldTurn} from "safe-bash-contracts/yield";
import {escapeHtmlText as escape} from "./html-escape.js";
import {readDocument, writeDocument, type Block, type Inline} from "safe-bash-command-pandoc";
import {formatCounter} from "./retained-docx-numbering.js";

/** Retain authored fonts, double, word-only and wavy underline, double strike, highlight, paragraph properties, table widths and page dimensions omitted by the HTML ODT writer,
 * preserving its normalized markup and other package parts. */
export async function rtfOdtFonts(html: Uint8Array, signal: AbortSignal, blocks: readonly DocBlock[], stories?: DocxStories, source?: Uint8Array, trackRevisions = false, namedStyles: readonly RtfStyle[] = []): Promise<Uint8Array> {
  const {pageSize, defaultTabStop} = blocks[0] ?? {};
  const document = await readDocument({bytes: html}, {from: "html"}, {signal});
  // Paragraph metadata travels through HTML Divs. These are not authored
  // sections: Writer can insert extra paragraphs when reopening their boundaries.
  const flow = (blocks: readonly Block[]): Block[] => blocks.flatMap(block => {
    if (block.t !== "Div") return [block];
    const [attributes, children] = block.c;
    const content = flow(children);
    return !attributes[0] && !attributes[1].length && attributes[2].some(([name]) => name.startsWith("data-rtf-"))
      ? content : [{...block, c: [attributes, content]}];
  });
  const result = await writeDocument({...document, blocks: flow(document.blocks)}, {to: "odt"}, {signal, resources: {async resolve(source, _base, resourceSignal) {
    (resourceSignal ?? signal).throwIfAborted();
    const [, blockIndex, styleIndex, rowIndex, columnIndex] = source.split(":");
    const block = blocks[Number(blockIndex)];
    const styles = block?.kind === "paragraph" ? block.styles : block?.kind === "table" ? block.cellStyles?.[Number(rowIndex)]?.[Number(columnIndex)] : undefined;
    const image = styles?.[Number(styleIndex)]?.image;
    const identity = `rtf-image:${Number(blockIndex)}:${Number(styleIndex)}${block?.kind === "table" ? `:${Number(rowIndex)}:${Number(columnIndex)}` : ""}`;
    if (source !== identity || image?.bytes[0] !== 137) throw new Error("Unsupported RTF ODT image resource");
    return image.bytes;
  }}});
  if (result.kind !== "binary") throw new Error("ODT writer did not return a package");
  const bytes = result.bytes, parts = readZipArchiveEntries(bytes);
  let root = parseXml(new TextDecoder().decode(parts.get("content.xml")), {retainContent: true});
  const paragraphs: {inlines: readonly Inline[]; direction: string | undefined; alignment: string | undefined; leftIndent: string | undefined; firstLineIndent: string | undefined; rightIndent: string | undefined; tabStops: string | undefined; spaceAfter: string | undefined; spaceBefore: string | undefined; lineHeight: string | undefined; minimumLineHeight: string | undefined; widows: string | undefined; keepLines: string | undefined; keepNext: string | undefined; hiddenMark: string | undefined; paragraphFill: string | undefined; paragraphBorders: string | undefined}[] = [];
  const collect = (blocks: readonly Block[], alignment?: string, leftIndent?: string, firstLineIndent?: string, rightIndent?: string, tabStops?: string, spaceAfter?: string, spaceBefore?: string, lineHeight?: string, minimumLineHeight?: string, widows?: string, keepLines?: string, keepNext?: string, hiddenMark?: string, direction?: string, paragraphFill?: string, paragraphBorders?: string) => {
    for (const block of blocks) {
      if (block.t === "Para" || block.t === "Plain") paragraphs.push({inlines: block.c, alignment, leftIndent, firstLineIndent, rightIndent, tabStops, spaceAfter, spaceBefore, lineHeight, minimumLineHeight, widows, keepLines, keepNext, hiddenMark, direction, paragraphFill, paragraphBorders});
      else if (block.t === "Header") paragraphs.push({inlines: block.c[2], alignment, leftIndent, firstLineIndent, rightIndent, tabStops, spaceAfter, spaceBefore, lineHeight, minimumLineHeight, widows, keepLines, keepNext, hiddenMark, direction, paragraphFill, paragraphBorders});
      else if (block.t === "Div") collect(block.c[1], block.c[0][2].find(([name]) => name === "data-rtf-alignment")?.[1] ?? alignment, block.c[0][2].find(([name]) => name === "data-rtf-left-indent")?.[1] ?? leftIndent, block.c[0][2].find(([name]) => name === "data-rtf-first-line-indent")?.[1] ?? firstLineIndent, block.c[0][2].find(([name]) => name === "data-rtf-right-indent")?.[1] ?? rightIndent, block.c[0][2].find(([name]) => name === "data-rtf-tab-stops")?.[1] ?? tabStops, block.c[0][2].find(([name]) => name === "data-rtf-space-after")?.[1] ?? spaceAfter, block.c[0][2].find(([name]) => name === "data-rtf-space-before")?.[1] ?? spaceBefore, block.c[0][2].find(([name]) => name === "data-rtf-line-height")?.[1] ?? lineHeight, block.c[0][2].find(([name]) => name === "data-rtf-minimum-line-height")?.[1] ?? minimumLineHeight, block.c[0][2].find(([name]) => name === "data-rtf-widows")?.[1] ?? widows, block.c[0][2].find(([name]) => name === "data-rtf-keep-lines")?.[1] ?? keepLines, block.c[0][2].find(([name]) => name === "data-rtf-keep-next")?.[1] ?? keepNext, block.c[0][2].find(([name]) => name === "data-rtf-hidden-mark")?.[1] ?? hiddenMark, block.c[0][2].find(([name]) => name === "data-rtf-direction")?.[1] ?? direction, block.c[0][2].find(([name]) => name === "data-rtf-paragraph-fill")?.[1] ?? paragraphFill, block.c[0][2].find(([name]) => name === "data-rtf-paragraph-borders")?.[1] ?? paragraphBorders);
      else if (block.t === "Table") {
        collect(block.c[1][1]);
        for (const row of [...block.c[3][1], ...block.c[4].flatMap(body => [...body[2], ...body[3]]), ...block.c[5][1]])
          for (const cell of row[1]) collect(cell[4]);
      }
    }
  };
  collect(document.blocks);
  const replacements = new Map<XmlElement, string>(), families = new Map<string, string>(), sizes = new Map<string, string>(), colors = new Map<string, string>(), highlights = new Map<string, string>(), kerning = new Map<string, string>();
  const paragraphFormats = new Map<string, {name: string; properties: string; parent: string | undefined; master?: string}>(), paragraphStyles = new Map<XmlElement, string>();
  const namedParagraphs = new Map<XmlElement, RtfStyle>();
  const textAlignments = new Map<XmlElement, NonNullable<DocBlock["textAlignment"]>>();
  const contextualParagraphs = new Set<XmlElement>();
  const characterFormats = new Map<string, {name: string; parent: string; weight: string}>();
  const textFormats = new Map<string, string>(), markerStyles = new Map<XmlElement, string>();
  const tableFormats = new Map<number, string>(), tableStyles = new Map<XmlElement, string>();
  const columnFormats = new Map<number, string>();
  const rubyStyles = new Map<string, string>(), rubyTextStyles = new Map<string, string>();
  const tables = blocks.filter(block => block.kind === "table").values();
  const elements: XmlElement[] = [], pending = [root];
  while (pending.length) {
    const node = pending.pop()!;
    elements.push(node);
    if (node.name !== "text:note") pending.push(...[...node.children].reverse());
  }
  const names = new Set(elements.flatMap(node => node.attributes.filter(attribute => attribute.name === "style:name").map(attribute => attribute.value)));
  const automatic = elements.find(node => node.name === "office:automatic-styles")!;
  let styles: XmlElement | undefined, plainLink: string | undefined;
  const unstyled = (inlines: readonly Inline[]): boolean => inlines.every(inline => inline.t === "Span"
    ? inline.c[0][2].every(([name, value]) => name === "data-rtf-color" ? value === "auto" || value === "#000000"
      : !["data-rtf-underline", "data-rtf-strike", "data-rtf-position", "data-rtf-highlight", "data-rtf-shadow", "data-rtf-imprint", "data-rtf-character-spacing", "data-rtf-horizontal-scale"].includes(name)) && unstyled(inline.c[1])
    : inline.t === "Str" || inline.t === "Space" || inline.t === "SoftBreak" || inline.t === "LineBreak" || inline.t === "Code" && inline.c[1].replaceAll(" ", "") === "");
  const bookmarkParagraphs = new Map<XmlElement, NonNullable<DocBlock["bookmarks"]>>();
  const outlineLevels = new Map<XmlElement, number>();
  const sequences = new Set<string>();
  const tag = (node: XmlElement, content: string) => `<${outlineLevels.has(node) ? "text:h" : node.name}${outlineLevels.has(node) ? ` text:outline-level="${outlineLevels.get(node)}"${!paragraphStyles.has(node) && !node.attributes.some(a => a.name === "text:style-name") ? ' text:style-name="Standard"' : ""}` : ""}${node.attributes.map(attribute => ` ${attribute.name}="${escape(attribute.value)}"`).join("")}${paragraphStyles.has(node) ? ` text:style-name="${paragraphStyles.get(node)}"` : ""}${markerStyles.has(node) ? ` xmlns:loext="urn:org:documentfoundation:names:experimental:office:xmlns:loext:1.0" loext:marker-style-name="${markerStyles.get(node)}"` : ""}${tableStyles.has(node) ? ` table:style-name="${tableStyles.get(node)}"` : ""}${content ? `>${node.name === "office:text" && sequences.size ? `<text:sequence-decls>${[...sequences].map(name => `<text:sequence-decl text:display-outline-level="0" text:name="${escape(name)}"/>`).join("")}</text:sequence-decls>` : ""}${content}</${outlineLevels.has(node) ? "text:h" : node.name}>` : "/>"}`;
  const serialize = (node: XmlElement): string => replacements.get(node) ?? tag(node, node.content.map(child => child.kind === "element" ? serialize(child) : child.kind === "text" || child.kind === "cdata" ? escape(child.text) : "").join(""));
  const body = elements.find(node => node.name === "office:text")!;
  // HTML note IDs become sections, which Writer cannot lay out inside notes.
  // Code carries exact whitespace through HTML; its monospace font is not authored.
  const noteBody = (node: XmlElement): string => {
    signal.throwIfAborted();
    const content = node.content.map(child => child.kind === "element" ? noteBody(child) : child.kind === "text" ? escape(child.text) : "").join("");
    return node.name === "text:section" || node.name === "text:span" && node.attributes.some(a => a.name === "text:style-name" && a.value === "Source_20_Text") ? content : tag(node, content);
  };
  const notes = elements.filter(node => node.name === "text:note");
  for (const note of notes) {
    const content = note.children.find(node => node.name === "text:note-body")!;
    replacements.set(content, noteBody(content));
  }
  const noteStyles = blocks.flatMap(block => block.kind === "table" ? block.cellStyles?.flat(2) ?? [] : block.styles ?? []).filter(style => style.noteId);
  const endnotes = noteStyles.some(style => style.noteKind === "endnote");
  if (endnotes) {
    if (notes.length !== noteStyles.length) throw new Error("RTF ODT note mismatch");
    let footnote = 0, endnote = 0;
    for (const [index, note] of notes.entries()) {
      signal.throwIfAborted();
      const kind = noteStyles[index]!.noteKind ?? "footnote";
      const citation = note.children.find(node => node.name === "text:note-citation")!;
      replacements.set(citation, tag(citation, kind === "endnote" ? formatCounter(++endnote, "lowerRoman") : String(++footnote)));
      replacements.set(note, tag({...note, attributes: note.attributes.map(attribute => attribute.name === "text:note-class" ? {...attribute, value: kind} : attribute)}, note.children.map(serialize).join("")));
    }
  }
  const paragraphLists = new Map<XmlElement, NonNullable<DocBlock["list"]>>();
  const listStyles = new Map<number, string>();
  const sectionPages = new Map<string, NonNullable<DocBlock["pageSize"]>>(), sectionParagraphs = new Map<XmlElement, string>();
  const columnSections = new Map<XmlElement, NonNullable<DocBlock["pageSize"]>>(), sectionColumnStyles = new Map<NonNullable<DocBlock["pageSize"]>, string>();
  const breaks = new Map<XmlElement, "page" | "column">(), bodyParts: (XmlElement | false | "page" | "column")[] = [];
  const blankBreakStyles = new Map<"page" | "column", string>();
  if (blocks.some(block => block.kind === "pageBreak" || block.kind === "columnBreak" || block.kind === "pageBreakBefore" || block.pageBreakBefore || block.list || block.outline || block.bookmarks?.length || block.paragraphStyle || block.textAlignment || block.spacingContext?.enabled || (block.pageSize?.columnCount ?? 1) > 1)) {
    let index = 0, pendingBreak: false | "page" | "column" = false, pendingSection: string | undefined;
    for (const [blockIndex, block] of blocks.entries()) {
      signal.throwIfAborted();
      if (block.kind === "pageBreakBefore" && block.pageSize) {
        pendingSection = `RtfSection${sectionPages.size + 1}`;
        sectionPages.set(pendingSection, block.pageSize);
        if (block.pageSize.sectionType === "oddPage" || block.pageSize.sectionType === "evenPage") pendingSection += "First";
      } else if (block.kind === "pageBreak" || block.kind === "columnBreak") {
        if (!bodyParts.length || pendingBreak) bodyParts.push(pendingBreak);
        pendingBreak = block.kind === "columnBreak" ? "column" : "page";
      } else if (block.kind === "paragraph" || block.kind === "heading" || block.kind === "table") {
        if (block.kind === "paragraph" && !block.text && !block.styles?.length && blocks[blockIndex - 1]?.kind === "pageBreak") bodyParts.push(pendingBreak);
        else {
          const node = body.children[index++];
          if (!node) throw new Error("RTF ODT page-break paragraph mismatch");
          if (block.pageSize) {
            columnSections.set(node, block.pageSize);
            if ((block.pageSize.columnCount ?? 1) > 1 && !sectionColumnStyles.has(block.pageSize)) sectionColumnStyles.set(block.pageSize, `RtfColumns${sectionColumnStyles.size + 1}`);
          }
          let paragraph = node;
          while (paragraph.name === "text:section" && paragraph.children.length === 1) paragraph = paragraph.children[0]!;
          if (pendingSection) {sectionParagraphs.set(paragraph, pendingSection); pendingSection = undefined;}
          if (block.textAlignment) textAlignments.set(paragraph, block.textAlignment);
          if (block.paragraphStyle) namedParagraphs.set(paragraph, block.paragraphStyle);
          if (block.spacingContext?.enabled) contextualParagraphs.add(paragraph);
          if (pendingBreak || block.pageBreakBefore) breaks.set(paragraph, pendingBreak || "page");
          if (block.outline) outlineLevels.set(paragraph, block.outline.level);
          if (block.bookmarks?.length) bookmarkParagraphs.set(paragraph, block.bookmarks);
          if (block.list) {
            paragraphLists.set(node, block.list);
            if (!listStyles.has(block.list.id)) {
              const levels = block.list.levels.map((level, index) => {
                const tag = level.format === 23 ? "text:list-level-style-bullet" : "text:list-level-style-number";
                const placeholders = [...level.text].filter(char => char.charCodeAt(0) < 9);
                const first = placeholders[0], last = placeholders.at(-1);
                const prefix = first === undefined ? "" : level.text.slice(0, level.text.indexOf(first));
                const suffix = last === undefined ? "" : level.text.slice(level.text.lastIndexOf(last) + 1);
                const properties = level.format === 23 ? `text:bullet-char="${escape(level.text)}"` : `style:num-format="${level.format === 1 ? "I" : level.format === 4 ? "a" : "1"}"${level.format === 4 ? ' style:num-letter-sync="true"' : ""} style:num-prefix="${escape(prefix)}" style:num-suffix="${escape(suffix)}" text:start-value="${level.start}" text:display-levels="${placeholders.length}"`;
                const family = level.sourceFontFamily;
                const labelProperties = family || level.size || level.bold !== undefined || level.italic !== undefined || level.strike !== undefined ? `<style:text-properties${level.bold === undefined ? "" : ` fo:font-weight="${level.bold ? "bold" : "normal"}"`}${level.italic === undefined ? "" : ` fo:font-style="${level.italic ? "italic" : "normal"}"`}${level.strike === undefined ? "" : ` style:text-line-through-style="${level.strike ? "solid" : "none"}" style:text-line-through-type="${level.strike ? "single" : "none"}"`}${family ? ` fo:font-family="${escape(family)}"` : ""}${level.size ? ` fo:font-size="${level.size}pt"` : ""}/>` : "";
                let labelStyle = textFormats.get(labelProperties);
                if (labelProperties && !labelStyle) {
                  let serial = textFormats.size;
                  do {labelStyle = `RtfText${++serial}`;} while (names.has(labelStyle));
                  names.add(labelStyle); textFormats.set(labelProperties, labelStyle);
                }
                return `<${tag} text:level="${index + 1}"${labelStyle ? ` text:style-name="${labelStyle}"` : ""} ${properties}${level.isLegal ? ' xmlns:loext="urn:org:documentfoundation:names:experimental:office:xmlns:loext:1.0" loext:is-legal="true"' : ""}><style:list-level-properties${level.alignment === 2 ? ' fo:text-align="end"' : level.alignment === 1 ? ' fo:text-align="center"' : ""} text:list-level-position-and-space-mode="label-alignment"><style:list-level-label-alignment text:label-followed-by="${level.follow === 1 ? "space" : level.follow === 2 ? "nothing" : "listtab"}"${level.follow === 0 ? ' text:list-tab-stop-position="0.5in"' : ""} fo:text-indent="${(level.firstLineIndent ?? 0) / 1440}in" fo:margin-left="${(level.leftIndent ?? 0) / 1440}in"/></style:list-level-properties></${tag}>`;
              }).join("");
              listStyles.set(block.list.id, `<text:list-style style:name="RtfList${block.list.id}">${levels}</text:list-style>`);
            }
          }
          bodyParts.push(node);
        }
        pendingBreak = false;
      }
    }
    if (pendingBreak) bodyParts.push(pendingBreak);
    if (index !== body.children.length) throw new Error("RTF ODT page-break paragraph mismatch");
    for (const kind of ["page", "column"] as const) if (bodyParts.includes(kind)) {
      let serial = 0, name: string;
      do {name = `RtfPageBreak${++serial}`;} while (names.has(name));
      names.add(name); blankBreakStyles.set(kind, name);
      const properties = `<style:paragraph-properties fo:break-before="${kind}"/>`;
      paragraphFormats.set(properties, {name, properties, parent: undefined});
    }
  }
  let paragraph = 0, bibliography = false, dropdowns = false, checkbox = false, formText = false, doubleUnderline: string | undefined, wordUnderline: string | undefined, waveUnderline: string | undefined, doubleStrike: string | undefined;
  for (const node of elements) {
    if (node.name === "table:table") {
      await yieldTurn(signal);
      const source = tables.next().value;
      if (!source) throw new Error("RTF ODT table mismatch");
      const widths = source.columnWidths, width = widths?.reduce((total, width) => total + width, 0);
      if (width) {
        let name = tableFormats.get(width);
        if (!name) {
          let serial = tableFormats.size;
          do {name = `RtfTable${++serial}`;} while (names.has(name));
          names.add(name); tableFormats.set(width, name);
        }
        tableStyles.set(node, name);
        // Equal columns already divide the fixed table width evenly.
        if (widths && widths.some(value => value !== widths[0])) {
          let columns = "";
          for (const width of widths) {
            await yieldTurn(signal);
            let name = columnFormats.get(width);
            if (!name) {
              let serial = columnFormats.size;
              do {name = `RtfColumn${++serial}`;} while (names.has(name));
              names.add(name); columnFormats.set(width, name);
            }
            columns += `<table:table-column table:style-name="${name}"/>`;
          }
          for (const child of node.children) if (child.name === "table:table-column") {
            replacements.set(child, columns); columns = "";
          }
        }
      }
    }
    if (node.name !== "text:p" && node.name !== "text:h") continue;
    await yieldTurn(signal);
    const source = paragraphs[paragraph++];
    const named = namedParagraphs.get(node), parent = named ? `RtfStyle${named.index}` : contextualParagraphs.size ? "Standard" : undefined;
    if (!source) throw new Error("RTF ODT paragraph mismatch");
    // Use the reader's actual whitespace and paragraph normalization. Source
    // emphasis and links may split a family across any number of output spans.
    let text = "", offset = 0, index = 0;
    const plainLinks = new Set<number>();
    const checkboxLinks = new Set<number>();
    const dropdownLinks = new Set<number>();
    const textFieldLinks = new Set<number>();
    const rubyLinks = new Set<number>();
    const runs: {characterStyle: string | undefined; characterWeight: string | undefined; boldReset: string | undefined; end: number; languageCs: string | undefined; language: string | undefined; languageAsian: string | undefined; italicCs: string | undefined; boldCs: string | undefined; sizeCs: string | undefined; familyCs: string | undefined; family: string | undefined; size: string | undefined; color: string | undefined; hidden: string | undefined; outline: string | undefined; border: string | undefined; position: string | undefined; autoKerning: string | undefined; smallCaps: string | undefined; caps: string | undefined; underline: string | undefined; strike: string | undefined; highlight: string | undefined; pageField: string | undefined; citation: string | undefined; shadow: string | undefined; imprint: string | undefined; horizontalScale: string | undefined; characterSpacing: string | undefined; bold?: boolean; italic?: boolean}[] = [];
    const append = (value: string, language: string | undefined, languageAsian: string | undefined, family: string | undefined, size: string | undefined, color: string | undefined, hidden: string | undefined, outline: string | undefined, border: string | undefined, position: string | undefined, autoKerning: string | undefined, smallCaps: string | undefined, caps: string | undefined, underline: string | undefined, strike: string | undefined, highlight: string | undefined, pageField: string | undefined, citation: string | undefined, shadow: string | undefined, imprint: string | undefined, characterSpacing: string | undefined, horizontalScale: string | undefined, sizeCs: string | undefined, familyCs: string | undefined, boldCs: string | undefined, italicCs: string | undefined, languageCs: string | undefined, boldReset: string | undefined, characterStyle: string | undefined, characterWeight: string | undefined) => {
      if (!value) return;
      text += value;
      const previous = runs.at(-1);
      if (!pageField && previous && previous.characterStyle === characterStyle && previous.characterWeight === characterWeight && previous.boldReset === boldReset && previous.pageField === pageField && previous.italicCs === italicCs && previous.boldCs === boldCs && previous.sizeCs === sizeCs && previous.familyCs === familyCs && previous.languageCs === languageCs && previous.languageAsian === languageAsian && previous.language === language && previous.family === family && previous.size === size && previous.color === color && previous.hidden === hidden && previous.outline === outline && previous.border === border && previous.position === position && previous.caps === caps && previous.autoKerning === autoKerning && previous.smallCaps === smallCaps && previous.underline === underline && previous.strike === strike && previous.highlight === highlight && previous.citation === citation && previous.shadow === shadow && previous.imprint === imprint && previous.characterSpacing === characterSpacing && previous.horizontalScale === horizontalScale) previous.end = text.length;
      else runs.push({characterStyle, characterWeight, boldReset, end: text.length, languageCs, language, languageAsian, italicCs, boldCs, sizeCs, familyCs, family, size, color, hidden, outline, border, position, autoKerning, smallCaps, caps, underline, strike, highlight, pageField, citation, shadow, imprint, characterSpacing, horizontalScale});
    };
    const read = (inlines: readonly Inline[], language?: string, languageAsian?: string, family?: string, size?: string, color?: string, hidden?: string, outline?: string, border?: string, position?: string, autoKerning?: string, smallCaps?: string, caps?: string, underline?: string, strike?: string, highlight?: string, pageField?: string, citation?: string, bold = false, italic = false, shadow?: string, imprint?: string, characterSpacing?: string, horizontalScale?: string, sizeCs?: string, familyCs?: string, boldCs?: string, italicCs?: string, languageCs?: string, boldReset?: string, characterStyle?: string, characterWeight?: string) => {
      // An empty styled span carries the real PAR's marker without adding text.
      if (!inlines.length && (family || size)) runs.push({characterStyle, characterWeight, boldReset, end: text.length, languageCs, language, languageAsian, italicCs, boldCs, sizeCs, familyCs, family, size, color, hidden, outline, border, position, autoKerning, smallCaps, caps, underline, strike, highlight, pageField, citation, bold, italic, shadow, imprint, characterSpacing, horizontalScale});
      for (const inline of inlines) {
        if (inline.t === "Str") append(inline.c, language, languageAsian, family, size, color, hidden, outline, border, position, autoKerning, smallCaps, caps, underline, strike, highlight, pageField, citation, shadow, imprint, characterSpacing, horizontalScale, sizeCs, familyCs, boldCs, italicCs, languageCs, boldReset, characterStyle, characterWeight);
        else if (inline.t === "Space" || inline.t === "SoftBreak") append(" ", language, languageAsian, family, size, color, hidden, outline, border, position, autoKerning, smallCaps, caps, underline, strike, highlight, pageField, citation, shadow, imprint, characterSpacing, horizontalScale, sizeCs, familyCs, boldCs, italicCs, languageCs, boldReset, characterStyle, characterWeight);
        else if (inline.t === "LineBreak") append("\n", language, languageAsian, family, size, color, hidden, outline, border, position, autoKerning, smallCaps, caps, underline, strike, highlight, pageField, citation, shadow, imprint, characterSpacing, horizontalScale, sizeCs, familyCs, boldCs, italicCs, languageCs, boldReset, characterStyle, characterWeight);
        else if (inline.t === "Span") read(inline.c[1], inline.c[0][2].find(([name]) => name === "data-rtf-language")?.[1] ?? language, inline.c[0][2].find(([name]) => name === "data-rtf-language-asian")?.[1] ?? languageAsian, inline.c[0][2].find(([name]) => name === "data-rtf-font-family")?.[1] ?? family, inline.c[0][2].find(([name]) => name === "data-rtf-font-size")?.[1] ?? size, inline.c[0][2].find(([name]) => name === "data-rtf-color")?.[1] ?? color, inline.c[0][2].find(([name]) => name === "data-rtf-hidden")?.[1] ?? hidden, inline.c[0][2].find(([name]) => name === "data-rtf-outline")?.[1] ?? outline, inline.c[0][2].find(([name]) => name === "data-rtf-border")?.[1] ?? border, inline.c[0][2].find(([name]) => name === "data-rtf-position")?.[1] ?? position, inline.c[0][2].find(([name]) => name === "data-rtf-auto-kerning")?.[1] ?? autoKerning, inline.c[0][2].find(([name]) => name === "data-rtf-small-caps")?.[1] ?? smallCaps, inline.c[0][2].find(([name]) => name === "data-rtf-caps")?.[1] ?? caps, inline.c[0][2].find(([name]) => name === "data-rtf-underline")?.[1] ?? underline, inline.c[0][2].find(([name]) => name === "data-rtf-strike")?.[1] ?? strike, inline.c[0][2].find(([name]) => name === "data-rtf-highlight")?.[1] ?? highlight, inline.c[0][2].find(([name]) => name === "data-rtf-page-field")?.[1] ?? pageField, citation, bold, italic, inline.c[0][2].find(([name]) => name === "data-rtf-shadow")?.[1] ?? shadow, inline.c[0][2].find(([name]) => name === "data-rtf-imprint")?.[1] ?? imprint, inline.c[0][2].find(([name]) => name === "data-rtf-character-spacing")?.[1] ?? characterSpacing, inline.c[0][2].find(([name]) => name === "data-rtf-horizontal-scale")?.[1] ?? horizontalScale, inline.c[0][2].find(([name]) => name === "data-rtf-font-size-cs")?.[1] ?? sizeCs, inline.c[0][2].find(([name]) => name === "data-rtf-font-family-cs")?.[1] ?? familyCs, inline.c[0][2].find(([name]) => name === "data-rtf-bold-cs")?.[1] ?? boldCs, inline.c[0][2].find(([name]) => name === "data-rtf-italic-cs")?.[1] ?? italicCs, inline.c[0][2].find(([name]) => name === "data-rtf-language-cs")?.[1] ?? languageCs, inline.c[0][2].find(([name]) => name === "data-rtf-bold-reset")?.[1] ?? boldReset, inline.c[0][2].find(([name]) => name === "data-rtf-character-style")?.[1] ?? characterStyle, inline.c[0][2].find(([name]) => name === "data-rtf-character-weight")?.[1] ?? characterWeight);
        else if (inline.t === "Link" || inline.t === "Cite") {
          if (inline.t === "Link" && inline.c[0][2].some(([name, value]) => name === "data-rtf-ruby" && value === "true")) rubyLinks.add(text.length);
          if (inline.t === "Link" && inline.c[0][2].some(([name, value]) => name === "data-rtf-dropdown" && value === "true")) dropdownLinks.add(text.length);
          if (inline.t === "Link" && inline.c[0][2].some(([name, value]) => name === "data-rtf-checkbox" && value === "true")) checkboxLinks.add(text.length);
          if (inline.t === "Link" && inline.c[0][2].some(([name, value]) => (name === "data-rtf-formtext" || name === "data-rtf-sequence") && value === "true")) textFieldLinks.add(text.length);
          if (inline.t === "Link" && (inline.c[2][0].startsWith("https://") || inline.c[2][0].startsWith("http://")) &&
              (!color || color === "auto" || color === "#000000") && !underline && !strike && !highlight && unstyled(inline.c[1])) plainLinks.add(text.length);
          read(inline.c[1], language, languageAsian, family, size, color, hidden, outline, border, position, autoKerning, smallCaps, caps, underline, strike, highlight, pageField,
            inline.t === "Link" && inline.c[0][2].some(([name, value]) => name === "data-rtf-citation" && value === "true") ? inline.c[2][0] : citation, bold, italic, shadow, imprint, characterSpacing, horizontalScale, sizeCs, familyCs, boldCs, italicCs, languageCs, boldReset, characterStyle, characterWeight);
        }
        else if (inline.t === "Strong" || inline.t === "Emph" || inline.t === "Underline" || inline.t === "Strikeout" || inline.t === "Superscript" || inline.t === "Subscript" || inline.t === "SmallCaps") read(inline.c, language, languageAsian, family, size, color, hidden, outline, border, position, autoKerning, smallCaps, caps, underline, strike, highlight, pageField, citation, bold || inline.t === "Strong", italic || inline.t === "Emph", shadow, imprint, characterSpacing, horizontalScale, sizeCs, familyCs, boldCs, italicCs, languageCs, boldReset, characterStyle, characterWeight);
        else if (inline.t === "Code") append(inline.c[1], language, languageAsian, family, size, color, hidden, outline, border, position, autoKerning, smallCaps, caps, underline, strike, highlight, pageField, citation, shadow, imprint, characterSpacing, horizontalScale, sizeCs, familyCs, boldCs, italicCs, languageCs, boldReset, characterStyle, characterWeight);
        else if (inline.t !== "Image" && inline.t !== "Note") throw new Error(`Unsupported RTF ODT inline: ${inline.t}`);
      }
    };
    read(source.inlines);
    const box: RetainedParagraphBox | undefined = source.paragraphBorders ? JSON.parse(source.paragraphBorders) : undefined;
    const textAlignment = textAlignments.get(node);
    const attributes = `${textAlignment ? ` style:vertical-align="${textAlignment === "center" ? "middle" : textAlignment}"` : ""}${contextualParagraphs.has(node) ? ' style:contextual-spacing="true"' : ""}${named && !source.alignment ? ' fo:text-align="left"' : ""}${box ? ` fo:padding="0in"${(["left", "right", "top", "bottom"] as const).map(edge => {
      const border = box.borders[edge];
      const double = border?.style === "double";
      const component = double ? Math.round(Math.round(border.width / 3 * 2540 / 72) * 10000 / 2540) / 10000 : 0;
      return `${box.padding[edge] ? ` fo:padding-${edge}="${box.padding[edge]}pt"` : ""}${double ? ` style:border-line-width-${edge}="${component}in ${component}in ${component}in"` : ""} fo:border-${edge}="${border ? `${!double && border.width === 1 ? 0.99 : border.width}pt ${border.style === "single" ? "solid" : border.style} #${border.color.toLowerCase()}` : "none"}"`;
    }).join("")}` : ""}${source.paragraphFill ? ` fo:background-color="${escape(source.paragraphFill)}"` : ""}${source.direction === "rtl" ? ' style:writing-mode="rl-tb"' : ""}${source.keepNext === "true" ? ' fo:keep-with-next="always"' : ""}${source.keepLines === "true" ? ' fo:keep-together="always"' : ""}${source.widows !== undefined ? ` fo:widows="${escape(source.widows)}" fo:orphans="${escape(source.widows)}"` : ""}${breaks.has(node) ? ` fo:break-before="${breaks.get(node)}"` : ""}${source.minimumLineHeight ? ` style:line-height-at-least="${escape(source.minimumLineHeight)}"` : ""}${source.lineHeight ? ` fo:line-height="${escape(source.lineHeight)}"` : ""}${source.spaceBefore ? ` fo:margin-top="${escape(source.spaceBefore)}"` : ""}${source.spaceAfter ? ` fo:margin-bottom="${escape(source.spaceAfter)}"` : ""}${source.alignment ? ` fo:text-align="${source.alignment === "both" || source.alignment === "distribute" ? "justify" : escape(source.alignment)}"${source.alignment === "distribute" ? ' fo:text-align-last="justify" style:justify-single-word="false"' : ""}` : ""}${source.leftIndent ? ` fo:margin-left="${escape(source.leftIndent)}"` : ""}${source.firstLineIndent ? ` fo:text-indent="${escape(source.firstLineIndent)}"` : ""}${source.rightIndent ? ` fo:margin-right="${escape(source.rightIndent)}"` : ""}`;
    const tabs = source.tabStops?.split(";").map(stop => {
      const [position, alignment, leader] = stop.split(",");
      return `<style:tab-stop style:position="${Math.round(Math.round(Number(position) * 2540 / 72) * 10000 / 2540) / 10000}in"${alignment === "decimal" ? ' style:type="char" style:char="."' : alignment === "left" ? "" : ` style:type="${escape(alignment!)}"`}${leader === "dot" ? ' style:leader-style="dotted" style:leader-text="."' : leader === "underscore" ? ' style:leader-style="solid" style:leader-text="_"' : leader === "hyphen" ? ' style:leader-style="solid" style:leader-text="-"' : leader === "middleDot" ? ' style:leader-style="solid" style:leader-text="·"' : ""}/>`;
    }).join("");
    const marker = !textFieldLinks.size && text.replaceAll(" ", "") === "" ? runs.at(-1) : undefined;
    let markerProperties = marker?.family || marker?.size || marker?.bold || marker?.italic ? `<style:text-properties${marker.family ? ` fo:font-family="${escape(marker.family)}"` : ""}${marker.size ? ` fo:font-size="${escape(marker.size)}"` : ""}${marker.bold ? ' fo:font-weight="bold"' : named && (marker.boldReset || named.bold) ? ' fo:font-weight="normal"' : ""}${marker.italic ? ' fo:font-style="italic"' : named?.italic ? ' fo:font-style="normal"' : ""}` +
      `${marker.color === "auto" ? ' style:use-window-font-color="true"' : marker.color ? ` fo:color="${escape(marker.color)}"` : ""}${marker.autoKerning !== undefined ? ` style:letter-kerning="${escape(marker.autoKerning)}"` : ""}` +
      `${marker.underline && marker.underline !== "0" ? ` style:text-underline-style="${marker.underline === "4" ? "wave" : "solid"}"${marker.underline === "2" ? ' style:text-underline-type="double"' : ""} style:text-underline-width="auto" style:text-underline-color="font-color"${marker.underline === "3" ? ' style:text-underline-mode="skip-white-space" style:text-line-through-mode="skip-white-space"' : ""}` : text && marker.underline === "0" ? ' style:text-underline-style="none"' : ""}` +
      `${marker.strike ? ` style:text-line-through-style="solid" style:text-line-through-type="${marker.strike === "double" ? "double" : "single"}"` : ""}/>` : "";
    if (source.hiddenMark === "true") markerProperties = markerProperties
      ? markerProperties.replace("/>", ' text:display="none"/>') : '<style:text-properties text:display="none"/>';
    const properties = (attributes || tabs ? `<style:paragraph-properties${attributes}${tabs ? `><style:tab-stops>${tabs}</style:tab-stops></style:paragraph-properties>` : "/>"}` : "") + (text ? "" : markerProperties) + (text && (named?.bold || named?.italic) ? `<style:text-properties${named.bold ? ' fo:font-weight="normal"' : ""}${named.italic ? ' fo:font-style="normal"' : ""}/>` : "");
    const master = sectionParagraphs.get(node);
    if (properties || master) {
      const key = JSON.stringify([properties, parent, master]);
      let name = paragraphFormats.get(key)?.name;
      if (!name) {
        let serial = paragraphFormats.size;
        do {name = `${source.leftIndent || source.firstLineIndent || source.rightIndent ? "RtfIndent" : tabs ? "RtfTabs" : source.spaceBefore || source.spaceAfter || source.lineHeight || source.minimumLineHeight ? "RtfSpacing" : "RtfAlignment"}${++serial}`;} while (names.has(name));
        names.add(name); paragraphFormats.set(key, {name, properties, parent, ...(master ? {master} : {})});
      }
      paragraphStyles.set(node, name);
    } else if (parent) paragraphStyles.set(node, parent);
    if (text && markerProperties) {
      let name = textFormats.get(markerProperties);
      if (!name) {
        let serial = textFormats.size;
        do {name = `RtfMarker${++serial}`;} while (names.has(name));
        names.add(name); textFormats.set(markerProperties, name);
      }
      markerStyles.set(node, name);
    }
    if (markerProperties && paragraph === 1 && bodyParts[0] === false && blocks[1]?.kind === "paragraph" && blocks[1].text === "") {
      let name = paragraphFormats.get(markerProperties)?.name;
      if (!name) {
        let serial = paragraphFormats.size;
        do {name = `RtfAlignment${++serial}`;} while (names.has(name));
        names.add(name); paragraphFormats.set(markerProperties, {name, properties: markerProperties, parent: undefined});
      }
      const blank = {...node, attributes: [], children: [], content: []};
      paragraphStyles.set(blank, name); bodyParts[0] = blank;
    }
    const styled = (value: string, markup?: string, spaceProperties: Record<string, string> = {}) => {
      if (text.slice(offset, offset + value.length) !== value) throw new Error("RTF ODT text mismatch");
      let result = "";
      for (let first = 0; first < value.length;) {
        while (runs[index] && runs[index]!.end <= offset) index++;
        const run = runs[index]!, length = Math.min(value.length - first, run.end - offset);
        let part = markup ?? escape(value.slice(first, first + length));
        if (run.pageField === "PAGE") part = `<text:page-number text:select-page="current">${part}</text:page-number>`;
        else if (run.pageField === "NUMPAGES") part = `<text:page-count>${part}</text:page-count>`;
        const painted = part, composite = marker && text ? {...spaceProperties} : undefined;
        if (named && !run.characterStyle && run.boldReset || run.horizontalScale !== undefined || run.characterSpacing !== undefined || run.shadow !== undefined || run.imprint !== undefined) {
          if (composite && run.horizontalScale !== undefined) composite["style:text-scale"] = `${run.horizontalScale}%`;
          const spacing = run.characterSpacing === undefined ? undefined : Number(run.characterSpacing) === 0 ? "normal" : `${Number(run.characterSpacing) / 20}pt`;
          if (composite && spacing !== undefined) composite["fo:letter-spacing"] = spacing;
          const shadow = run.shadow === undefined ? undefined : run.shadow === "true" ? "1pt 1pt" : "none";
          const relief = run.imprint === undefined ? undefined : run.imprint === "true" ? "engraved" : "none";
          if (composite && shadow !== undefined) composite["fo:text-shadow"] = shadow;
          if (composite && relief !== undefined) composite["style:font-relief"] = relief;
          const properties = `<style:text-properties${named && !run.characterStyle && run.boldReset ? ' fo:font-weight="normal"' : ""}${run.horizontalScale === undefined ? "" : ` style:text-scale="${escape(run.horizontalScale)}%"`}${spacing === undefined ? "" : ` fo:letter-spacing="${spacing}"`}${shadow === undefined ? "" : ` fo:text-shadow="${shadow}"`}${relief === undefined ? "" : ` style:font-relief="${relief}"`}/>`;
          let name = textFormats.get(properties);
          if (!name) {
            let serial = textFormats.size;
            do {name = `RtfText${++serial}`;} while (names.has(name));
            names.add(name); textFormats.set(properties, name);
          }
          part = `<text:span text:style-name="${name}">${part}</text:span>`;
        }
        if (run.language || run.languageAsian) {
          const attributes: Record<string, string> = {};
          for (const [value, prefix, suffix] of [[run.language, "fo:", ""], [run.languageAsian, "style:", "-asian"]]) {
            if (!value) continue;
            const locale = new Intl.Locale(value);
            attributes[`${prefix}language${suffix}`] = locale.language;
            attributes[`${prefix}country${suffix}`] = locale.region ?? "none";
          }
          if (composite) Object.assign(composite, attributes);
          const properties = `<style:text-properties${Object.entries(attributes).map(([name, value]) => ` ${name}="${escape(value)}"`).join("")}/>`;
          let name = textFormats.get(properties);
          if (!name) {
            let serial = textFormats.size;
            do {name = `RtfLanguage${++serial}`;} while (names.has(name));
            names.add(name); textFormats.set(properties, name);
          }
          part = `<text:span text:style-name="${name}">${part}</text:span>`;
        }
        if (run.position !== undefined) {
          if (composite) composite["style:text-position"] = run.position;
          const properties = `<style:text-properties style:text-position="${escape(run.position)}"/>`;
          let name = textFormats.get(properties);
          if (!name) {
            let serial = textFormats.size;
            do {name = `RtfPosition${++serial}`;} while (names.has(name));
            names.add(name); textFormats.set(properties, name);
          }
          part = `<text:span text:style-name="${name}">${part}</text:span>`;
        }
        if (run.hidden !== undefined) {
          const display = run.hidden === "true" ? "none" : "true";
          if (composite) composite["text:display"] = display;
          const properties = `<style:text-properties text:display="${display}"/>`;
          let name = textFormats.get(properties);
          if (!name) {
            let serial = textFormats.size;
            do {name = `RtfHidden${++serial}`;} while (names.has(name));
            names.add(name); textFormats.set(properties, name);
          }
          part = `<text:span text:style-name="${name}">${part}</text:span>`;
        }
        if (run.border) {
          const border = unpackRunBorder(BigInt(run.border));
          const attributes = {"loext:border": border ? `${border.width}pt ${border.style ?? "solid"} #${border.color}` : "none", "loext:padding": `${border?.space ?? 0}pt`,
            ...(border?.style === "double" ? {"loext:border-line-width": `${border.width / 3}pt ${border.width / 3}pt ${border.width / 3}pt`} : {})};
          if (composite) Object.assign(composite, attributes);
          const properties = `<style:text-properties${Object.entries(attributes).map(([name, value]) => ` ${name}="${value}"`).join("")}/>`;
          let name = textFormats.get(properties);
          if (!name) {
            let serial = textFormats.size;
            do {name = `RtfBorder${++serial}`;} while (names.has(name));
            names.add(name); textFormats.set(properties, name);
          }
          part = `<text:span text:style-name="${name}">${part}</text:span>`;
        }
        if (run.outline !== undefined) {
          if (composite) composite["style:text-outline"] = run.outline;
          const properties = `<style:text-properties style:text-outline="${run.outline}"/>`;
          let name = textFormats.get(properties);
          if (!name) {
            let serial = textFormats.size;
            do {name = `RtfOutline${++serial}`;} while (names.has(name));
            names.add(name); textFormats.set(properties, name);
          }
          part = `<text:span text:style-name="${name}">${part}</text:span>`;
        }
        if (run.smallCaps !== undefined) {
          const variant = run.smallCaps === "true" ? "small-caps" : "normal";
          if (composite) composite["fo:font-variant"] = variant;
          const properties = `<style:text-properties fo:font-variant="${variant}"/>`;
          let name = textFormats.get(properties);
          if (!name) {
            let serial = textFormats.size;
            do {name = `RtfSmallCaps${++serial}`;} while (names.has(name));
            names.add(name); textFormats.set(properties, name);
          }
          part = `<text:span text:style-name="${name}">${part}</text:span>`;
        }
        if (run.underline === "2") {
          if (composite) Object.assign(composite, {"style:text-underline-style": "solid", "style:text-underline-type": "double"});
          if (!doubleUnderline) {
            let serial = 0;
            do {doubleUnderline = `RtfDoubleUnderline${++serial}`;} while (names.has(doubleUnderline));
            names.add(doubleUnderline);
          }
          part = `<text:span text:style-name="${doubleUnderline}">${part}</text:span>`;
        }
        if (run.underline === "3") {
          if (composite) Object.assign(composite, {"style:text-underline-style": "solid", "style:text-underline-mode": "skip-white-space"});
          if (!wordUnderline) {
            let serial = 0;
            do {wordUnderline = `RtfWordUnderline${++serial}`;} while (names.has(wordUnderline));
            names.add(wordUnderline);
          }
          part = `<text:span text:style-name="${wordUnderline}">${part}</text:span>`;
        }
        if (run.underline === "4") {
          if (composite) composite["style:text-underline-style"] = "wave";
          if (!waveUnderline) {
            let serial = 0;
            do {waveUnderline = `RtfWaveUnderline${++serial}`;} while (names.has(waveUnderline));
            names.add(waveUnderline);
          }
          part = `<text:span text:style-name="${waveUnderline}">${part}</text:span>`;
        }
        if (run.strike === "double") {
          if (composite) Object.assign(composite, {"style:text-line-through-style": "solid", "style:text-line-through-type": "double"});
          if (!doubleStrike) {
            let serial = 0;
            do {doubleStrike = `RtfDoubleStrike${++serial}`;} while (names.has(doubleStrike));
            names.add(doubleStrike);
          }
          part = `<text:span text:style-name="${doubleStrike}">${part}</text:span>`;
        }
        if (run.caps !== undefined) {
          const transform = run.caps === "true" ? "uppercase" : "none";
          if (composite) composite["fo:text-transform"] = transform;
          const properties = `<style:text-properties fo:text-transform="${transform}"/>`;
          let name = textFormats.get(properties);
          if (!name) {
            let serial = textFormats.size;
            do {name = `RtfCaps${++serial}`;} while (names.has(name));
            names.add(name); textFormats.set(properties, name);
          }
          part = `<text:span text:style-name="${name}">${part}</text:span>`;
        }
        if (run.autoKerning) {
          if (composite) composite["style:letter-kerning"] = run.autoKerning;
          let name = kerning.get(run.autoKerning);
          if (!name) {
            let serial = kerning.size;
            do {name = `RtfKerning${++serial}`;} while (names.has(name));
            names.add(name); kerning.set(run.autoKerning, name);
          }
          part = `<text:span text:style-name="${name}">${part}</text:span>`;
        }
        if (run.highlight) {
          if (composite) composite["fo:background-color"] = run.highlight;
          let name = highlights.get(run.highlight);
          if (!name) {
            let serial = highlights.size;
            do {name = `RtfHighlight${++serial}`;} while (names.has(name));
            names.add(name); highlights.set(run.highlight, name);
          }
          part = `<text:span text:style-name="${name}">${part}</text:span>`;
        }
        if (run.color) {
          if (composite) {
            delete composite["fo:color"]; delete composite["style:use-window-font-color"];
            composite[run.color === "auto" ? "style:use-window-font-color" : "fo:color"] = run.color === "auto" ? "true" : run.color;
          }
          let name = colors.get(run.color);
          if (!name) {
            let serial = colors.size;
            do {name = `RtfColor${++serial}`;} while (names.has(name));
            names.add(name); colors.set(run.color, name);
          }
          part = `<text:span text:style-name="${name}">${part}</text:span>`;
        }
        if (run.size) {
          if (composite) composite["fo:font-size"] = run.size;
          let name = sizes.get(run.size);
          if (!name) {
            let serial = sizes.size;
            do {name = `RtfSize${++serial}`;} while (names.has(name));
            names.add(name); sizes.set(run.size, name);
          }
          part = `<text:span text:style-name="${name}">${part}</text:span>`;
        }
        if (run.languageCs || run.sizeCs || run.familyCs || run.boldCs !== undefined || run.italicCs !== undefined) {
          if (composite && run.sizeCs) composite["style:font-size-complex"] = run.sizeCs;
          if (composite && run.familyCs) composite["style:font-family-complex"] = run.familyCs;
          if (composite && run.italicCs !== undefined) composite["style:font-style-complex"] = run.italicCs === "true" ? "italic" : "normal";
          if (composite && run.boldCs !== undefined) composite["style:font-weight-complex"] = run.boldCs === "true" ? "bold" : "normal";
          const localeCs = run.languageCs ? new Intl.Locale(run.languageCs) : undefined;
          if (composite && localeCs) {composite["style:language-complex"] = localeCs.language; composite["style:country-complex"] = (localeCs.region ?? "none");}
          const properties = `<style:text-properties${localeCs ? ` style:language-complex="${escape(localeCs.language)}" style:country-complex="${escape((localeCs.region ?? "none"))}"` : ""}${run.sizeCs ? ` style:font-size-complex="${escape(run.sizeCs)}"` : ""}${run.familyCs ? ` style:font-family-complex="${escape(run.familyCs)}"` : ""}${run.italicCs === undefined ? "" : ` style:font-style-complex="${run.italicCs === "true" ? "italic" : "normal"}"`}${run.boldCs === undefined ? "" : ` style:font-weight-complex="${run.boldCs === "true" ? "bold" : "normal"}"`}/>`;
          let name = textFormats.get(properties);
          if (!name) {
            let serial = textFormats.size;
            do {name = `RtfComplexFont${++serial}`;} while (names.has(name));
            names.add(name); textFormats.set(properties, name);
          }
          part = `<text:span text:style-name="${name}">${part}</text:span>`;
        }
        if (run.family) {
          if (composite) composite["fo:font-family"] = run.family;
          let name = families.get(run.family);
          if (!name) {
            let serial = families.size;
            do {name = `RtfFont${++serial}`;} while (names.has(name));
            names.add(name); families.set(run.family, name);
          }
          part = `<text:span text:style-name="${name}">${part}</text:span>`;
        }
        if (composite) {
          const properties = `<style:text-properties${Object.entries(composite).map(([name, value]) => ` ${name}="${escape(value)}"`).join("")}/>`;
          let name = textFormats.get(properties);
          if (!name) {
            let serial = textFormats.size;
            do {name = `RtfSpace${++serial}`;} while (names.has(name));
            names.add(name); textFormats.set(properties, name);
          }
          part = `<text:span text:style-name="${name}">${painted}</text:span>`;
        }
        if (run.characterStyle) {
          let name = run.characterStyle;
          if (run.characterWeight) {
            const key = `${run.characterStyle}:${run.characterWeight}`;
            name = characterFormats.get(key)?.name ?? `RtfCharacter${characterFormats.size + 1}`;
            characterFormats.set(key, {name, parent: run.characterStyle, weight: run.characterWeight});
          }
          part = `<text:span text:style-name="${name}">${part}</text:span>`;
        }
        result += part; first += length; offset += length;
      }
      return result;
    };
    const render = (element: XmlElement, spaceProperties: Record<string, string> = {}): string => {
      if (marker && text && element.name === "text:span") {
        const name = element.attributes.find(a => a.name === "text:style-name")?.value;
        const properties = elements.find(n => n.name === "style:style" && n.attributes.some(a => a.name === "style:name" && a.value === name))?.children.find(n => n.name === "style:text-properties");
        spaceProperties = {...spaceProperties, ...Object.fromEntries((properties?.attributes ?? []).map(a => [a.name, a.value]))};
      }
      if (element.name === "draw:frame" || element.name === "text:note") return serialize(element);
      if (element.name === "text:s") {
        const count = Number(element.attributes.find(attribute => attribute.name === "text:c")?.value ?? 1);
        return Array.from({length: count}, () => styled(" ", "<text:s/>", spaceProperties)).join("");
      }
      if (element.name === "text:line-break") return styled("\n", serialize(element));
      if (element.name === "text:tab") return styled("\t", serialize(element));
      while (runs[index] && runs[index]!.end <= offset) index++;
      const first = offset, firstRun = index, citation = runs[index]?.citation;
      const start = offset;
      const content = element.content.map(child => child.kind === "element" ? render(child, spaceProperties) : child.kind === "text" ? styled(child.text, undefined, spaceProperties) : "").join("");
      const href = element.name === "text:a" && element.attributes.find(attribute => attribute.name === "xlink:href")?.value;
      if (href && rubyLinks.has(first)) {
        signal.throwIfAborted();
        const [, blockIndex, styleIndex] = href.split(":");
        const block = blocks[Number(blockIndex)], sourceStyles = block?.styles, value = block?.text;
        const ruby = sourceStyles?.[Number(styleIndex)]?.ruby;
        if (href !== `rtf-ruby:${Number(blockIndex)}:${Number(styleIndex)}` || block?.kind !== "paragraph" || value === undefined || !ruby) throw new Error("Unsupported RTF ODT ruby carrier");
        let annotation = "", base = "", annotationStyle: NonNullable<DocBlock["styles"]>[number] | undefined;
        for (let at = Number(styleIndex); sourceStyles![at]?.ruby?.id === ruby.id; at++) {
          signal.throwIfAborted();
          const run = sourceStyles![at]!;
          if (run.ruby!.annotation) {annotation += value.slice(run.start, run.end); annotationStyle ??= run;}
          else base += value.slice(run.start, run.end);
        }
        if (!annotationStyle || text.slice(first, offset) !== base) throw new Error("RTF ODT ruby text mismatch");
        if (!styles) {
          styles = parseXml(new TextDecoder().decode(parts.get("styles.xml")), {retainContent: true});
          for (const node of styles.children.flatMap(child => child.children))
            for (const attribute of node.attributes) if (attribute.name === "style:name") names.add(attribute.value);
        }
        const alignment = ruby.alignment === "distributeSpace" ? "distribute-space" : ruby.alignment === "distributeLetter" ? "distribute-letter" : ruby.alignment;
        let name = rubyStyles.get(alignment);
        if (!name) {let serial = rubyStyles.size; do {name = `RtfRuby${++serial}`;} while (names.has(name)); names.add(name); rubyStyles.set(alignment, name);}
        const properties = `<style:text-properties fo:font-size="${annotationStyle.size}pt" fo:font-family="${escape(annotationStyle.sourceFontFamily ?? "Times New Roman")}"/>`;
        let characterStyle = rubyTextStyles.get(properties);
        if (!characterStyle) {let serial = rubyTextStyles.size; do {characterStyle = `RtfRubyText${++serial}`;} while (names.has(characterStyle)); names.add(characterStyle); rubyTextStyles.set(properties, characterStyle);}
        return `<text:ruby text:style-name="${name}"><text:ruby-base>${content}</text:ruby-base><text:ruby-text text:style-name="${characterStyle}">${escape(annotation)}</text:ruby-text></text:ruby>`;
      }
      if (href && textFieldLinks.has(first)) {
        signal.throwIfAborted();
        const [, blockIndex, styleIndex] = href.split(":");
        const block = blocks[Number(blockIndex)], sourceStyles = block?.styles, value = block?.text;
        const style = sourceStyles?.[Number(styleIndex)], field = style?.documentField;
        if (href !== `rtf-${field?.name === "sequence" ? "sequence" : "formtext"}:${Number(blockIndex)}:${Number(styleIndex)}` || block?.kind !== "paragraph" || value === undefined || (field?.name !== "bookmark-ref" && field?.name !== "form-text" && field?.name !== "sequence")) throw new Error("Unsupported RTF ODT text field carrier");
        let end = style!.end;
        for (let at = Number(styleIndex) + 1; at < sourceStyles!.length && sourceStyles![at]!.documentField?.name === field.name && sourceStyles![at]!.documentField?.id === field.id && sourceStyles![at]!.start === end; at++) end = sourceStyles![at]!.end;
        const cache = value.slice(style!.start, end);
        if (text.slice(first, offset) !== (cache || "\ufffc")) throw new Error("RTF ODT text field cache mismatch");
        if (field.name === "sequence") {
          sequences.add(field.sequence);
          return `<text:sequence text:name="${escape(field.sequence)}" text:ref-name="ref${field.id}" text:formula="ooow:${escape(field.formula ?? `${field.sequence}+1`)}" style:num-format="${escape(field.numberFormat ?? "1")}">${cache ? content : ""}</text:sequence>`;
        }
        if (field.name === "bookmark-ref") return `<text:bookmark-ref text:reference-format="text" text:ref-name="${escape(field.target)}">${cache ? content : ""}</text:bookmark-ref>`;
        formText = true;
        return `<field:fieldmark-start field:type="vnd.oasis.opendocument.field.FORMTEXT"/><field:fieldmark-separator/>${cache ? content : ""}<field:fieldmark-end/>`;
      }
      if (href && dropdownLinks.has(first)) {
        const [, blockIndex, styleIndex] = href.split(":");
        const block = blocks[Number(blockIndex)], dropdown = block?.styles?.[Number(styleIndex)]?.legacyDropdown;
        if (href !== `rtf-dropdown:${Number(blockIndex)}:${Number(styleIndex)}` || block?.kind !== "paragraph" || !dropdown || text.slice(first, offset) !== "\ufffc") throw new Error("Unsupported RTF ODT dropdown carrier");
        dropdowns = true;
        const parameters = dropdown.choices.map(value => {
          signal.throwIfAborted();
          return `<field:param field:name="Dropdown_ListEntry" field:value="${escape(value).replaceAll("\n", "&#10;").replaceAll("\r", "&#13;").replaceAll("\t", "&#9;")}"/>`;
        }).join("");
        return `<field:fieldmark field:type="vnd.oasis.opendocument.field.FORMDROPDOWN">${parameters}<field:param field:name="Dropdown_Selected" field:value="${dropdown.selection}"/></field:fieldmark>`;
      }
      if (href && checkboxLinks.has(first)) {
        const [, blockIndex, styleIndex] = href.split(":");
        const block = blocks[Number(blockIndex)], field = block?.styles?.[Number(styleIndex)]?.documentField;
        if (href !== `rtf-checkbox:${Number(blockIndex)}:${Number(styleIndex)}` || block?.kind !== "paragraph" || field?.name !== "form-checkbox" || text.slice(first, offset) !== "\ufffc") throw new Error("Unsupported RTF ODT checkbox carrier");
        checkbox = true;
        return `<field:fieldmark field:type="vnd.oasis.opendocument.field.FORMCHECKBOX">${field.checked ? '<field:param field:name="Checkbox_Checked" field:value="true"/>' : ""}</field:fieldmark>`;
      }
      if (element.name === "text:a" && citation && element.attributes.some(attribute => attribute.name === "xlink:href" && attribute.value === citation)) {
        signal.throwIfAborted();
        const [prefix, blockIndex, styleIndex, row, column] = citation.split(":");
        const block = blocks[Number(blockIndex)], cell = row !== undefined && column !== undefined;
        const sourceStyles = cell ? block?.cellStyles?.[Number(row)]?.[Number(column)] : block?.styles;
        const value = cell ? block?.rows?.[Number(row)]?.[Number(column)] : block?.text;
        const style = sourceStyles?.[Number(styleIndex)], field = style?.documentField;
        if (prefix !== "rtf-citation" || citation !== `rtf-citation:${Number(blockIndex)}:${Number(styleIndex)}${cell ? `:${Number(row)}:${Number(column)}` : ""}` || block?.kind !== (cell ? "table" : "paragraph") || value === undefined || (field?.name !== "bibliography-mark" && field?.name !== "bookmark-page")) throw new Error("Unsupported RTF ODT citation carrier");
        let end = style!.end;
        for (let at = Number(styleIndex) + 1; at < sourceStyles!.length && sourceStyles![at]!.documentField === field && sourceStyles![at]!.start === end; at++) end = sourceStyles![at]!.end;
        const cache = value.slice(style!.start, end);
        if (offset - first !== cache.length || text.slice(first, offset) !== cache) throw new Error("RTF ODT citation cache mismatch");
        if (firstRun !== index || runs[firstRun]?.end !== offset) throw new Error("RTF ODT citation boundary mismatch");
        if (field.name === "bookmark-page") return `<text:bookmark-ref text:reference-format="page" text:ref-name="${escape(field.target)}">${content}</text:bookmark-ref>`;
        bibliography = true; offset = first; index = firstRun;
        return styled(cache, `<text:bibliography-mark text:identifier="${escape(field.identifier).replaceAll("\n", "&#10;").replaceAll("\t", "&#9;")}" text:bibliography-type="article" text:title="${escape(cache).replaceAll("\n", "&#10;").replaceAll("\t", "&#9;")}">${content}</text:bibliography-mark>`, spaceProperties);
      }
      if (href && plainLinks.has(start)) {
        if (!plainLink) {
          styles = parseXml(new TextDecoder().decode(parts.get("styles.xml")), {retainContent: true});
          for (const node of styles.children.flatMap(child => child.children))
            for (const attribute of node.attributes) if (attribute.name === "style:name") names.add(attribute.value);
          let serial = 0;
          do {plainLink = `RtfPlainLink${++serial}`;} while (names.has(plainLink));
          names.add(plainLink);
        }
        // Writer resolves both hyperlink states against common character styles,
        // not the automatic styles used for the label's font spans.
        return tag({...element, attributes: [...element.attributes.filter(attribute => attribute.name !== "text:style-name" && attribute.name !== "text:visited-style-name"),
          ...["style-name", "visited-style-name"].map(localName => ({name: `text:${localName}`, localName, namespace: "urn:oasis:names:tc:opendocument:xmlns:text:1.0", value: plainLink!}))]}, content);
      }
      // A singleton SP loses outer span styles on Writer import. Its complete
      // painted style is independent of the PAR marker and includes emphasis.
      if (marker && text && content && element.name === "text:span" && element.attributes.length === 1 && element.attributes[0]!.name === "text:style-name") return content;
      // The HTML bridge uses Code to carry body tabs and spaces through normalization.
      if (element.name === "text:span" && element.attributes.some(attribute => attribute.name === "text:style-name" && attribute.value === "Source_20_Text") && element.content.length && element.content.every(child => child.kind === "element" && (child.name === "text:tab" || child.name === "text:s" && !child.attributes.length && !child.content.length))) return content;
      return tag(element, content);
    };
    replacements.set(node, render(node));
    if (offset !== text.length) throw new Error("RTF ODT text mismatch");
  }
  if (paragraph !== paragraphs.length) throw new Error("RTF ODT paragraph mismatch");
  if (!tables.next().done) throw new Error("RTF ODT table mismatch");
  if (formText || checkbox || dropdowns) root = {...root, attributes: [...root.attributes, {name: "xmlns:field", localName: "field", namespace: "http://www.w3.org/2000/xmlns/", value: "urn:openoffice:names:experimental:ooo-ms-interop:xmlns:field:1.0"}]};
  for (const [paragraph, marks] of bookmarkParagraphs) {
    const parsed = parseXml(tag(root, serialize(paragraph)), {retainContent: true}).children[0]!;
    replacements.set(paragraph, rtfOdtBookmarks(parsed, marks, signal));
  }
  if (bodyParts.length) {
    let content = "", active = 0, depth = 0, serial = 0;
    const previous = new Map<number, number>();
    let section: DocBlock["pageSize"], columnSection = false, columnSerial = 0;
    for (const part of bodyParts) {
      signal.throwIfAborted();
      const nextSection = typeof part !== "object" ? section : columnSections.get(part);
      if (section !== nextSection) {
        while (depth > 0) {content += "</text:list-item></text:list>"; depth--;}
        active = 0;
        if (columnSection) content += "</text:section>";
        section = nextSection;
        columnSection = (section?.columnCount ?? 1) > 1;
        if (columnSection) content += `<text:section text:name="RtfColumns${++columnSerial}" text:style-name="${sectionColumnStyles.get(section!)}">`;
      }
      const list = typeof part !== "object" ? undefined : paragraphLists.get(part);
      const targetDepth = list?.id === active ? list.level + 1 : 0;
      while (depth > targetDepth) {content += "</text:list-item></text:list>"; depth--;}
      if (list) {
        if (depth === list.level + 1) content += "</text:list-item><text:list-item>";
        while (depth <= list.level) {
          const last = depth === 0 ? previous.get(list.id) : undefined;
          content += `<text:list text:style-name="RtfList${list.id}" xml:id="rtf-list-${++serial}"${last ? ` text:continue-list="rtf-list-${last}"` : ""}><text:list-item${last ? ` text:start-value="${list.number}"` : ""}>`;
          if (!depth) previous.set(list.id, serial);
          depth++;
        }
      }
      active = list?.id ?? 0;
      content += typeof part !== "object" ? part ? `<text:p text:style-name="${blankBreakStyles.get(part)}"/>` : "<text:p/>" : serialize(part);
    }
    while (depth--) content += "</text:list-item></text:list>";
    if (columnSection) content += "</text:section>";
    replacements.set(body, tag(body, content));
  }
  const width = pageSize && docxPageDimension(String(Math.round(pageSize.width * 20)), 612);
  const height = pageSize && docxPageDimension(String(Math.round(pageSize.height * 20)), 792);
  const sized = width !== undefined && height !== undefined && (width !== 612 || height !== 792);
  const orientation = pageSize?.orientation === "landscape" ? ' style:print-orientation="landscape"' : "";
  const numbering = pageSize?.pageNumberFormat && pageSize.pageNumberFormat !== "decimal" ? `${pageSize.pageNumberFormat.endsWith("Letter") ? ' style:num-letter-sync="true"' : ""} style:num-format="${formatCounter(1, pageSize.pageNumberFormat)}"` : "";
  const margins = pageSize?.margins;
  const margined = margins !== undefined && (["left", "right", "top", "bottom"] as const).some(side => Math.round(margins[side] * 2540 / 72) !== 2000);
  const formatted = sectionColumnStyles.size || sequences.size || bookmarkParagraphs.size || outlineLevels.size || listStyles.size || notes.length || rubyStyles.size || formText || checkbox || dropdowns || bibliography || families.size || sizes.size || colors.size || highlights.size || kerning.size || doubleUnderline || wordUnderline || waveUnderline || doubleStrike || paragraphFormats.size || textFormats.size || tableFormats.size || plainLink;
  const tabbed = elements.some(node => node.name === "text:tab");
  const tabDistance = tabbed || defaultTabStop !== undefined;
  const storyXml = {header: "", footer: ""}, storyStyles = new Map<string, string>();
  for (const kind of ["header", "footer"] as const) {
    let paragraph = "";
    for (const part of stories?.[kind] ?? []) {
      signal.throwIfAborted();
      if (!("text" in part) && !("field" in part)) continue;
      if ("paragraphEnd" in part && part.paragraphEnd) {storyXml[kind] += `<text:p>${paragraph}</text:p>`; paragraph = ""; continue;}
      const properties = `<style:text-properties fo:font-family="${escape(part.sourceFontFamily ?? "Times New Roman")}" fo:font-size="${part.size ?? 12}pt" style:letter-kerning="${!!part.autoKerning}"${part.bold ? ' fo:font-weight="bold"' : ""}${part.italic ? ' fo:font-style="italic"' : ""}${part.color ? ` fo:color="#${escape(part.color)}"` : ""}/>`;
      let name = storyStyles.get(properties);
      if (!name) {name = `${kind === "header" ? "RtfHeader" : "RtfFooter"}${storyStyles.size + 1}`; storyStyles.set(properties, name);}
      const content = "field" in part ? part.field === "PAGE" ? '<text:page-number text:select-page="current">1</text:page-number>' : "<text:page-count>1</text:page-count>"
        : escape(part.text).replaceAll(" ", "<text:s/>").replaceAll("\t", "<text:tab/>").replaceAll("\n", "<text:line-break/>");
      paragraph += `<text:span text:style-name="${name}">${content}</text:span>`;
    }
    if (paragraph) storyXml[kind] += `<text:p>${paragraph}</text:p>`;
  }
  const {header, footer} = storyXml;
  if (!formatted && !sized && !orientation && !margined && !tabDistance && !header && !footer && !trackRevisions && !namedStyles.length) return bytes;
  if (formatted || tabbed) {
    if ([...textFormats.keys()].some(properties => properties.includes("loext:border")) && !root.attributes.some(attribute => attribute.name === "xmlns:loext"))
      root = {...root, attributes: [...root.attributes, {name: "xmlns:loext", localName: "loext", namespace: "http://www.w3.org/2000/xmlns/", value: "urn:org:documentfoundation:names:experimental:office:xmlns:loext:1.0"}]};
    if (sequences.size) root = {...root, attributes: [...root.attributes, {name: "xmlns:ooow", localName: "ooow", namespace: "http://www.w3.org/2000/xmlns/", value: "http://openoffice.org/2004/writer"}]};
    replacements.set(automatic, tag(automatic, [...sectionColumnStyles].map(([page, name]) => `<style:style style:name="${name}" style:family="section">${odtColumnProperties(rtfColumns(page))}</style:style>`).join("") + [...characterFormats.values()].map(({name, parent, weight}) => `<style:style style:name="${name}" style:family="text" style:parent-style-name="${parent}"><style:text-properties fo:font-weight="${weight}"/></style:style>`).join("") + [...listStyles.values()].join("") + automatic.content.map(child => child.kind === "element" ? serialize(child) : child.kind === "text" ? escape(child.text) : "").join("") + [...rubyStyles].map(([alignment, name]) => `<style:style style:name="${name}" style:family="ruby"><style:ruby-properties style:ruby-align="${alignment}" style:ruby-position="above"/></style:style>`).join("") + [...families].map(([family, name]) => `<style:style style:name="${name}" style:family="text"><style:text-properties fo:font-family="${escape(family)}"/></style:style>`).join("") + [...sizes].map(([size, name]) => `<style:style style:name="${name}" style:family="text"><style:text-properties fo:font-size="${escape(size)}"/></style:style>`).join("") + [...colors].map(([color, name]) => `<style:style style:name="${name}" style:family="text"><style:text-properties ${color === "auto" ? 'style:use-window-font-color="true"' : `fo:color="${escape(color)}"`}/></style:style>`).join("") + [...highlights].map(([color, name]) => `<style:style style:name="${name}" style:family="text"><style:text-properties fo:background-color="${escape(color)}"/></style:style>`).join("") + [...kerning].map(([value, name]) => `<style:style style:name="${name}" style:family="text"><style:text-properties style:letter-kerning="${escape(value)}"/></style:style>`).join("") + (doubleUnderline ? `<style:style style:name="${doubleUnderline}" style:family="text"><style:text-properties style:text-underline-style="solid" style:text-underline-type="double"/></style:style>` : "") + (wordUnderline ? `<style:style style:name="${wordUnderline}" style:family="text"><style:text-properties style:text-underline-style="solid" style:text-underline-mode="skip-white-space"/></style:style>` : "") + (waveUnderline ? `<style:style style:name="${waveUnderline}" style:family="text"><style:text-properties style:text-underline-style="wave"/></style:style>` : "") + (doubleStrike ? `<style:style style:name="${doubleStrike}" style:family="text"><style:text-properties style:text-line-through-style="solid" style:text-line-through-type="double"/></style:style>` : "") + [...paragraphFormats.values()].map(({properties, name, parent, master}) => `<style:style style:name="${name}" style:family="paragraph"${master ? ` style:master-page-name="${master}"` : ""}${parent ? ` style:parent-style-name="${parent}"` : ""}>${properties}</style:style>`).join("") + [...textFormats].map(([properties, name]) => `<style:style style:name="${name}" style:family="text">${properties}</style:style>`).join("") + [...tableFormats].map(([width, name]) => `<style:style style:name="${name}" style:family="table"><style:table-properties style:width="${width}pt" table:align="left"/></style:style>`).join("") + [...columnFormats].map(([width, name]) => `<style:style style:name="${name}" style:family="table-column"><style:table-column-properties style:column-width="${width}pt"/></style:style>`).join("")));
    parts.set("content.xml", new TextEncoder().encode(`<?xml version="1.0" encoding="UTF-8"?>${serialize(root)}`));
  }
  if (sectionPages.size || sized || orientation || numbering || margined || tabDistance || header || footer || plainLink || rubyTextStyles.size || endnotes || namedStyles.length) {
    styles ??= parseXml(new TextDecoder().decode(parts.get("styles.xml")), {retainContent: true});
    if (tabDistance || plainLink || rubyTextStyles.size || endnotes || namedStyles.length) {
      const officeStyles = styles.children.find(node => node.name === "office:styles")!;
      replacements.set(officeStyles, tag(officeStyles, officeStyles.content.map(child => child.kind === "element" ? serialize(child) : child.kind === "text" ? escape(child.text) : "").join("") + namedStyles.map(rtfOdtStyle).join("") + [...rubyTextStyles].map(([properties, name]) => `<style:style style:name="${name}" style:family="text">${properties}</style:style>`).join("") + (tabDistance ? `<style:default-style style:family="paragraph"><style:paragraph-properties style:tab-stop-distance="${Math.round(Math.round((defaultTabStop ?? 36) * 2540 / 72) * 10000 / 2540) / 10000}in"/></style:default-style>` : "") + (plainLink ? `<style:style style:name="${plainLink}" style:family="text"><style:text-properties fo:color="#000000" style:text-underline-style="none"/></style:style>` : "") + (endnotes ? '<text:notes-configuration text:note-class="endnote" style:num-format="i" text:start-value="0"/>' : "")));
    }
    // Preserve the existing 2cm spelling when the parsed margins resolve to it.
    const pageMargins = header || footer ? stories!.margins : margins;
    const margin = margined || header || footer ? `fo:margin-left="${pageMargins!.left}pt" fo:margin-right="${pageMargins!.right}pt" fo:margin-top="${header ? pageMargins!.header : pageMargins!.top}pt" fo:margin-bottom="${footer ? pageMargins!.footer : pageMargins!.bottom}pt"` : 'fo:margin="2cm"';
    // Writer reserves the header-to-body region with a 1mm content minimum;
    // dynamic spacing lets header text consume the gap without shifting the body.
    const minimumStoryHeight = 72 / 25.4;
    const headerHeight = header ? Math.max(minimumStoryHeight, pageMargins!.top - pageMargins!.header) : 0;
    const headerLayout = header ? `<style:header-style><style:header-footer-properties fo:min-height="${headerHeight}pt" fo:margin-bottom="${headerHeight - minimumStoryHeight}pt" style:dynamic-spacing="true"/></style:header-style>` : "";
    // Footer content ends at its page offset; dynamic space reserves the body margin.
    const footerHeight = footer ? Math.max(minimumStoryHeight, pageMargins!.bottom - pageMargins!.footer) : 0;
    const footerLayout = footer ? `<style:footer-style><style:header-footer-properties fo:min-height="${footerHeight}pt" fo:margin-top="${footerHeight - minimumStoryHeight}pt" style:dynamic-spacing="true"/></style:footer-style>` : "";
    let sectionLayouts = "", sectionMasters = "";
    for (const [name, page] of sectionPages) for (const first of page.sectionType === "oddPage" || page.sectionType === "evenPage" ? [true, false] : [false]) {
      const selected = first ? `${name}First` : name;
      sectionLayouts += `<style:page-layout style:name="${selected}"${first ? ` style:page-usage="${page.sectionType === "evenPage" ? "left" : "right"}"` : ""}><style:page-layout-properties fo:page-width="${page.width}pt" fo:page-height="${page.height}pt"${page.pageNumberFormat?.endsWith("Letter") ? ' style:num-letter-sync="true"' : ""} style:num-format="${formatCounter(1, page.pageNumberFormat ?? "decimal")}"${page.orientation === "landscape" ? ' style:print-orientation="landscape"' : ""}${page.margins ? ` fo:margin-left="${page.margins.left}pt" fo:margin-right="${page.margins.right}pt" fo:margin-top="${page.margins.top}pt" fo:margin-bottom="${page.margins.bottom}pt"` : ""}/></style:page-layout>`;
      sectionMasters += `<style:master-page style:name="${selected}" style:page-layout-name="${selected}"${first ? ` style:next-style-name="${name}"` : ""}>${header ? `<style:header>${header}</style:header>` : ""}${footer ? `<style:footer>${footer}</style:footer>` : ""}</style:master-page>`;
    }
    const layout = sectionPages.size || sized || orientation || numbering || margined || header || footer ? `<office:automatic-styles>${[...storyStyles].map(([properties, name]) => `<style:style style:name="${name}" style:family="text">${properties}</style:style>`).join("")}<style:page-layout style:name="RtfPage"><style:page-layout-properties fo:page-width="${width ?? 612}pt" fo:page-height="${height ?? 792}pt"${orientation}${numbering} ${margin}/>${headerLayout}${footerLayout}</style:page-layout>${sectionLayouts}</office:automatic-styles><office:master-styles><style:master-page style:name="Standard" style:page-layout-name="RtfPage"${header || footer ? `>${header ? `<style:header>${header}</style:header>` : ""}${footer ? `<style:footer>${footer}</style:footer>` : ""}</style:master-page>` : "/>"}${sectionMasters}</office:master-styles>` : "";
    parts.set("styles.xml", new TextEncoder().encode(`<?xml version="1.0" encoding="UTF-8"?>${tag(styles, styles.content.map(child => child.kind === "element" ? serialize(child) : child.kind === "text" ? escape(child.text) : "").join("") + layout + (!layout && namedStyles.length && !styles.children.some(node => node.name === "office:master-styles") ? "<office:master-styles/>" : ""))}`));
  }
  rtfOdtRevisions(parts, blocks, signal, trackRevisions);
  if (source) await rtfOdtComments(parts, source, signal);
  signal.throwIfAborted();
  return createStoredZipArchive(Object.fromEntries(parts));
}
