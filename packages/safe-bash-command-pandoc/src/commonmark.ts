import {gridTable} from "./grid-tables.js";
import {markdownTitleBlock} from "./markdown-title-block.js";
import {headingIdentifier} from "./heading-attributes.js";
import {nativeDivBlocks} from "./html.js";
import { parseDocument } from "yaml";
import { filterGfmHtml } from "./gfm-syntax.js";
import type { Block, Row, Inline, MetaValue } from "./ast-types.js";
function toMetaValue(val: unknown, stringValue: (value: string) => MetaValue): MetaValue | undefined {
  if (val === null) return { t: "MetaString", c: "" };
  if (typeof val === "string") return stringValue(val);
  if (typeof val === "number") return { t: "MetaString", c: String(val) };
  if (typeof val === "boolean") return { t: "MetaBool", c: val };
  if (Array.isArray(val)) {
    const items = val.map(value => toMetaValue(value, stringValue)).filter((x): x is MetaValue => x !== undefined);
    return { t: "MetaList", c: items };
  }
  if (val && typeof val === "object") {
    const map: Record<string, MetaValue> = {};
    for (const [k, v] of Object.entries(val)) {
      const mv = toMetaValue(v, stringValue);
      if (mv !== undefined) map[k] = mv;
    }
    return { t: "MetaMap", c: map };
  }
  return undefined;
}
import type { FormatSelection } from "./formats.js";
import type { AdapterContext, ReaderCapability } from "./types.js";
import { parseCommonMarkBlocks, type PendingBlock } from "./commonmark-blocks.js";
import { parseCommonMarkInlines, scanMarkdownRawAttribute } from "./commonmark-inlines.js";
import { decodeSyntax, fencedDivAttributes, readLabel } from "./commonmark-syntax.js";

/** Resident YAML frontmatter semantics; the retained reader uses caller-backed
 * composition and conversion with matching metadata behavior. */
export function parseCommonMarkMetadata(text: string, metadata: Record<string, MetaValue>,
  stringValue: (value: string) => MetaValue = c => ({t: "MetaString", c})): boolean {
  try {
    const doc = parseDocument(text);
    if (doc.errors.length) return false;
    const value = doc.toJS({maxAliasCount: 32});
    if (!value || typeof value !== "object" || Array.isArray(value)) return false;
    for (const [key, entry] of Object.entries(value as Record<string, unknown>)) {
      const converted = toMetaValue(entry, stringValue); if (converted !== undefined) metadata[key] = converted;
    }
    return true;
  } catch {return false;}
}

// Columns count Unicode characters, including when a storage page splits a surrogate pair.
export function expandPandocTabs() {
  let column = 0;
  return (text: string) => {
    let result = "", start = 0;
    for (let i = 0; i < text.length; i++) {
      const unit = text.charCodeAt(i);
      if (unit === 9) {
        const spaces = 4 - column % 4;
        result += text.slice(start, i) + " ".repeat(spaces);
        start = i + 1; column += spaces;
      } else if (unit === 10 || unit === 13) column = 0;
      else if (unit < 0xdc00 || unit > 0xdfff) column++;
    }
    return start ? result + text.slice(start) : text;
  };
}

export function pandocMarkdownExtensions(selection?: FormatSelection) {
  const name = selection?.name ?? selection?.descriptor?.name ?? "commonmark";
  return {...selection?.extensions, yaml_metadata_block: selection?.extensions.yaml_metadata_block ?? name !== "gfm", autolinkClasses: selection?.autolinkClasses ?? false, pandoc_code_blocks: true, pandoc_markdown: !["commonmark", "commonmark_x", "gfm"].includes(name), pandoc_html_blocks: true, pandoc_whitespace: ["commonmark", "commonmark_x", "gfm"].includes(name), pandoc_link_targets: ["gfm", "commonmark", "commonmark_x"].includes(name), pandoc_pipe_tables: !["gfm", "commonmark", "commonmark_x"].includes(name), pandoc_task_groups: ["gfm", "commonmark", "commonmark_x"].includes(name), pandoc_last_reference: !["gfm", "commonmark", "commonmark_x"].includes(name)};
}

export const readCommonMark: ReaderCapability["read"] = async (input, context, selection) => {
  let rawText = input.text ?? await context.decodeUtf8([input.bytes]);
  if (rawText.includes("\t")) {
    rawText = expandPandocTabs()(rawText);
    context.charge("retainedBytes", rawText.length * 2);
  }
  const document = await parseCommonMarkSource(rawText, input.base, context, pandocMarkdownExtensions(selection));
  // Pandoc collapses ordinary spaces after CommonMark has recognized hard breaks.
  // Only Space nodes change; code, raw content and the normative parser stay intact.
  async function normalize(value: unknown): Promise<void> {
    await context.cooperate();
    if (Array.isArray(value)) {
      let length = 0, previousSpace = false;
      for (const child of value) {
        const space = child !== null && typeof child === "object" && "t" in child && child.t === "Space";
        if (!space || !previousSpace) {await normalize(child); value[length++] = child;}
        else context.checkpoint();
        previousSpace = space;
      }
      value.length = length;
    } else if (value !== null && typeof value === "object") {
      for (const child of Object.values(value)) await normalize(child);
    }
  }
  await normalize(document);
  return document;
};

export async function parseCommonMarkSource(rawText: string, base: string | undefined, context: AdapterContext, extensions: FormatSelection["extensions"] = {}) {
  const citationsState = {note: 0};
  const metadata: Record<string, MetaValue> = {};
  let text = rawText;
  if (extensions.pandoc_title_block) {
    const authors: MetaValue[] = [];
    const end = await markdownTitleBlock(offset => rawText[offset] ?? "", {start: 0, end: rawText.length}, context, async (name, range) => {
      const c = await parseCommonMarkInlines({kind: "pendingInline", lines: rawText.slice(range.start, range.end).split("\n").map((text, index) => ({text: text.trim(), start: {line: index + 1, column: 1}}))}, [], context, extensions);
      const value: MetaValue = {t: "MetaInlines", c};
      if (name === "author") authors.push(value);
      else metadata[name] = value;
    });
    if (authors.length) metadata.author = {t: "MetaList", c: authors};
    text = rawText.slice(end);
  }
  const yamlBlock = /---[ \t]*\r?\n((?:[^\r\n]*\r?\n)*?)(?:---|\.\.\.)[ \t]*(?:\r?\n|$)/y;
  const pending = await parseCommonMarkBlocks(text, context, base, extensions, extensions.yaml_metadata_block === false ? undefined : async start => {
    yamlBlock.lastIndex = start;
    const match = yamlBlock.exec(text);
    if (!match) return;
    const strings: {text: string; value: {t: "MetaInlines"; c: readonly Inline[]} | {t: "MetaBlocks"; c: readonly Block[]}}[] = [];
    const parsed = parseCommonMarkMetadata(match[1]!, metadata, text => {
      // Pandoc uses the decoded trailing newline, including YAML chomping,
      // to distinguish block-valued scalars from ordinary inline strings.
      const value: typeof strings[number]["value"] = {t: /\n[ \t]*$/.test(text) ? "MetaBlocks" : "MetaInlines", c: []};
      strings.push({text, value}); return value;
    });
    for (const entry of strings) {
      if (entry.value.t === "MetaBlocks") entry.value.c = (await parseCommonMarkSource(entry.text, base, context,
        {...extensions, yaml_metadata_block: false, pandoc_title_block: false})).blocks;
      else entry.value.c = await parseCommonMarkInlines({kind: "pendingInline",
        lines: entry.text.split("\n").map((text, index) => ({text: text.trim(), start: {line: index + 1, column: 1}}))}, [], context, extensions);
    }
    return parsed ? start + match[0].length : undefined;
  });
  if (extensions.pandoc_last_reference) {
    const references = new Map<string, typeof pending.definitions[number]>();
    let sourceOffset = 0, sourceLine = 1;
    for (const definition of pending.definitions) {
      await context.cooperate();
      const previous = references.get(definition.label);
      if (previous && (decodeSyntax(previous.destination, context) !== decodeSyntax(definition.destination, context) ||
        decodeSyntax(previous.title, context) !== decodeSyntax(definition.title, context))) {
        const {line, column} = definition.source.start;
        while (sourceLine < line) {
          context.checkpoint();
          const char = text[sourceOffset++];
          if (char === "\r") {if (text[sourceOffset] === "\n") sourceOffset++; sourceLine++;}
          else if (char === "\n") sourceLine++;
        }
        const label = readLabel(text, sourceOffset + column - 1, context)!.label;
        context.report({code: "W_DUPLICATE_LINK_REFERENCE", operation: "read", format: "markdown",
          message: `Duplicate link reference '[${label}]' at line ${line} column ${column}`, location: `${line}:${column}`});
      }
      if (!previous) context.charge("retainedBytes", 48);
      references.set(definition.label, definition);
    }
  }
  extensions = {...extensions, citations: extensions.citations ?? (metadata.bibliography !== undefined || metadata.references !== undefined)};
  const identifiers = new Set<string>();
  const gfmIdentifiers = new Map<string, number>();
  const notes = new Map<string, Extract<PendingBlock, {kind: "footnote"}>>();
  function collect(blocks: readonly PendingBlock[], depth: number) {
    context.bound("depth", depth);
    for (const block of blocks) {
      context.checkpoint();
      if (block.kind === "footnote") {
        if (!notes.has(block.label)) {
          context.bound("references", notes.size + 1);
          context.charge("retainedBytes", block.label.length * 2 + 48);
          notes.set(block.label, block);
        } else if (extensions.pandoc_last_reference) notes.set(block.label, block);
      }
      if ("blocks" in block) collect(block.blocks, depth + 1);
      if (block.kind === "list") for (const item of block.items) collect(item.blocks, depth + 1);
      if (block.kind === "definitionList") for (const item of block.items) for (const definition of item.definitions) collect(definition.blocks, depth + 1);
    }
  }
  if (extensions.footnotes) collect(pending.blocks, 1);
  const active = new Set<string>();
  async function assemble(blocks: readonly PendingBlock[], depth: number, tight = false): Promise<Block[]> {
    context.bound("depth", depth);
    const result: Block[] = [];
    const footnote = async (label: string): Promise<Inline | undefined> => {
      const note = notes.get(label);
      if (!note || active.has(label)) return undefined;
      active.add(label);
      try {return {t: "Note", c: await assemble(note.blocks, depth + 1)};}
      finally {active.delete(label);}
    };
    for (let index = 0; index < blocks.length; index++) {
      let block = blocks[index]!;
      await context.cooperate();
      let caption: Block[] = [];
      const first = block.kind === "paragraph" ? block.inline.lines[0] : undefined;
      if (extensions.table_captions && block.kind === "paragraph" && first &&
        first.text.startsWith("Table:") && [" ", "\t"].includes(first.text[6] ?? "") && blocks[index + 1]?.kind === "table") {
        const lines = [{...first, text: first.text.slice(6).trimStart()}, ...block.inline.lines.slice(1)];
        caption = [{t: "Plain", c: await parseCommonMarkInlines({...block.inline, lines}, pending.definitions, context, extensions, footnote, citationsState)}];
        block = blocks[++index]!;
      }
      switch (block.kind) {
        case "table": {
          const following = blocks[index + 1];
          const first = following?.kind === "paragraph" ? following.inline.lines[0] : undefined;
          if (extensions.table_captions && !caption.length && following?.kind === "paragraph" && first &&
            first.text.startsWith(":") && [" ", "\t"].includes(first.text[1] ?? "")) {
            const lines = [{...first, text: first.text.slice(1).trimStart()}, ...following.inline.lines.slice(1)];
            caption = [{t: "Plain", c: await parseCommonMarkInlines({...following.inline, lines}, pending.definitions, context, extensions, footnote, citationsState)}];
            index++;
          }
          const row = async (cells: readonly string[]): Promise<Row> => {
            const values: Row[1][number][] = [];
            for (let i = 0; i < block.alignments.length; i++) {
              const text = cells[i] ?? "";
              const inlines = text ? await parseCommonMarkInlines({ kind: "pendingInline", lines: [{ text, start: block.source.start }] }, pending.definitions, context, extensions, footnote, citationsState) : [];
              values.push([["", [], []], "AlignDefault", 1, 1, inlines.length ? [{ t: "Plain", c: inlines }] : []]);
            }
            return [["", [], []], values];
          };
          const rows: Row[] = [];
          for (const cells of block.rows) rows.push(await row(cells));
          result.push({ t: "Table", c: [["", [], []], [null, caption], block.alignments.map((alignment, index) => [alignment, block.widths ? {t: "ColWidth", c: block.widths[index]!} : { t: "ColWidthDefault" }]), [["", [], []], block.header.length ? [await row(block.header)] : []], [[["", [], []], 0, [], rows]], [["", [], []], []]] });
          break;
        }
        case "definitionList": {
          const items: Extract<Block, {t: "DefinitionList"}>["c"][number][] = [];
          for (const item of block.items) {
            const definitions: Block[][] = [];
            for (const definition of item.definitions) definitions.push(await assemble(definition.blocks, depth + 1, definition.tight));
            items.push([await parseCommonMarkInlines(item.term, pending.definitions, context, extensions, footnote, citationsState), definitions]);
          }
          result.push({t: "DefinitionList", c: items});
          break;
        }
        case "paragraph": {
          const grid = extensions.grid_tables && block.inline.lines[0]?.text.startsWith("+-") ? gridTable(block.inline.lines.map(line => line.text), context) : undefined;
          if (grid) {
            const row = async (cells: string[]): Promise<Row> => {
              const values: Row[1][number][] = [];
              for (const cell of cells) {
                const parsed = await parseCommonMarkBlocks(cell, context, base, extensions);
                const content = await assemble(parsed.blocks, depth + 1);
                if (content.length === 1 && content[0]?.t === "Para") content[0] = {t: "Plain", c: content[0].c};
                values.push([["", [], []], "AlignDefault", 1, 1, content]);
              }
              return [["", [], []], values];
            };
            const rows: Row[] = [];
            for (const cells of grid.rows) rows.push(await row(cells));
            result.push({t: "Table", c: [["", [], []], [null, []], grid.widths.map(c => ["AlignDefault", {t: "ColWidth", c}]),
              [["", [], []], grid.header ? [await row(grid.header)] : []], [[["", [], []], 0, [], rows]], [["", [], []], []]]});
            if (grid.consumed < block.inline.lines.length) result.push(...await assemble([{...block, inline: {...block.inline, lines: block.inline.lines.slice(grid.consumed)}}], depth, tight));
            break;
          }
          const lines = block.inline.lines;
          const first = lines[0];
          if (extensions.line_blocks && first && (first.text === "|" || first.text.startsWith("| ") || first.text.startsWith("|\t"))) {
            const content: Inline[][] = [];
            let index = 0;
            while (index < lines.length) {
              const line = lines[index]!;
              if (line.text !== "|" && !line.text.startsWith("| ") && !line.text.startsWith("|\t")) break;
              let text = line.text.slice(2), indent = 0;
              while (text[indent] === " " || text[indent] === "\t") indent++;
              text = "\u00a0".repeat(indent) + text.slice(indent);
              index++;
              while (index < lines.length && lines[index]!.start.column > first.start.column) {
                text += " " + lines[index++]!.text.trim();
              }
              content.push(await parseCommonMarkInlines({kind: "pendingInline", lines: [{text, start: line.start}]}, pending.definitions, context, extensions, footnote, citationsState));
            }
            result.push({t: "LineBlock", c: content});
            if (index < lines.length) result.push(...await assemble([{...block, inline: {...block.inline, lines: lines.slice(index)}}], depth, tight));
            break;
          }
          const inlines = await parseCommonMarkInlines(block.inline, pending.definitions, context, extensions, footnote, citationsState);
          const image = inlines.length === 1 ? inlines[0] : undefined;
          if (extensions.implicit_figures && image?.t === "Image" && image.c[1].length) {
            result.push({t: "Figure", c: [["", [], []], [null, [{t: "Plain", c: image.c[1]}]], [{t: "Plain", c: inlines}]]});
          } else result.push({t: tight ? "Plain" : "Para", c: inlines});
          break;
        }
        case "heading": {
          let attributes: import("./ast-types.js").Attr = ["", [], []];
          const inlines = await parseCommonMarkInlines(block.inline, pending.definitions, context, extensions, footnote, citationsState,
            extensions.header_attributes ? value => {attributes = value;} : undefined);
          if (!attributes[0] && (extensions.auto_identifiers || extensions.gfm_auto_identifiers)) {
            const base = headingIdentifier(inlines, context, extensions.gfm_auto_identifiers);
            let id = base;
            if (extensions.gfm_auto_identifiers) {
              const count = gfmIdentifiers.get(base) ?? 0;
              if (!count) {context.charge("references", 1); context.charge("retainedBytes", base.length * 2);}
              if (count) id = `${base}-${count}`;
              gfmIdentifiers.set(base, count + 1);
            } else for (let suffix = 1; identifiers.has(id); suffix++) {context.checkpoint(); id = `${base}-${suffix}`;}
            attributes = [id, attributes[1], attributes[2]];
          }
          if (!extensions.gfm_auto_identifiers && attributes[0] && !identifiers.has(attributes[0])) {
            context.charge("references", 1); context.charge("retainedBytes", attributes[0].length * 2);
            identifiers.add(attributes[0]);
          }
          result.push({t: "Header", c: [block.level, attributes, inlines]});
          break;
        }
        case "thematicBreak": result.push({ t: "HorizontalRule" }); break;
        case "html": {
          const divs = extensions.native_divs ? await nativeDivBlocks(block.literal, context) : undefined;
          if (divs) result.push(...divs);
          else {
            const raw: Block = {t: "RawBlock", c: ["html", Object.hasOwn(extensions, "raw_html") ? filterGfmHtml(block.literal, context) : block.literal]};
            context.resourceTarget?.(raw.c, block.source.start.line);
            result.push(raw);
          }
          break;
        }
        case "code": {
          const decoded = decodeSyntax(block.info, context).trim();
          const literal = block.literal;
          if (extensions.raw_attribute && await scanMarkdownRawAttribute(0, offset => decoded[offset], context) === decoded.length) {
            result.push({t: "RawBlock", c: [decoded.slice(2, -1), literal]});
            break;
          }
          const info = decoded.split(" ")[0];
          const attributeText = decoded.startsWith("{") ? decoded : decoded.slice(info?.length ?? 0).trimStart();
          let attributes = extensions.fenced_code_attributes && attributeText.startsWith("{") && attributeText.endsWith("}")
            ? fencedDivAttributes(attributeText, context) : undefined;
          if (attributes && info && !decoded.startsWith("{")) attributes = [attributes[0], [info, ...attributes[1]], attributes[2]];
          result.push({ t: "CodeBlock", c: [attributes ?? ["", info ? [info] : [], []], literal] });
          break;
        }
        case "nativeDiv": {
          const div = (await nativeDivBlocks(block.literal, context))?.[0];
          if (div?.t === "Div") result.push({t: "Div", c: [div.c[0], await assemble(block.blocks, depth + 1)]});
          break;
        }
        case "div": result.push({t: "Div", c: [block.attributes, await assemble(block.blocks, depth + 1)]}); break;
        case "quote": result.push({ t: "BlockQuote", c: await assemble(block.blocks, depth + 1) }); break;
        case "list": {
          const items: Block[][] = [];
          for (const item of block.items) {
            const first = item.blocks[0];
            const task = item.task;
            const blocks = task && first?.kind === "paragraph" ? [{ ...first, inline: { ...first.inline, lines: first.inline.lines.map((line, i) => i ? line : { ...line, text: line.text.slice(4).trimStart() }) } }, ...item.blocks.slice(1)] : item.blocks;
            const assembled = await assemble(blocks, depth + 1, block.tight);
            const leading = assembled[0];
            if (task && (leading?.t === "Plain" || leading?.t === "Para")) {
              const marker: Inline = {t: "Str", c: task};
              assembled[0] = {t: leading.t, c: leading.c.length ? [marker, {t: "Space"}, ...leading.c] : [marker]};
            }
            items.push(assembled);
          }
          result.push(block.start === null ? { t: "BulletList", c: items } : { t: "OrderedList", c: [[block.start, block.style ?? "Decimal", block.marker === "(" ? "TwoParens" : block.marker === ")" ? "OneParen" : "Period"], items] });
          break;
        }
      }
    }
    return result;
  }
  const assembledBlocks = await assemble(pending.blocks, 1);
  return { blocks: assembledBlocks, metadata, resources: [] };
}

export const commonmarkReader: ReaderCapability = { format: "commonmark", read: readCommonMark };
