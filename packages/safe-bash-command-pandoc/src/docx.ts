import type {Paragraph, Table, DocumentModelContext, XmlElement} from "safe-bash-docx-engine";
import type {Block, Inline, Row, Alignment} from "./ast-types.js";
import type {AdapterContext, ReaderCapability, Resource} from "./types.js";
import {PandocError} from "./errors.js";
import {literalInlines} from "./literal-inlines.js";
import {rustDocumentWriter} from "./rust-document-writer.js";
import {headingText} from "./heading-attributes.js";
import {mathNamespaces, readDocxMath} from "./docx-math.js";
const attr = ["", [], []] as const;
// Named-font glyphs verified against Pandoc 3.14, not Unicode private-use text.
const symbols: ReadonlyMap<string, ReadonlyMap<string, string>> = new Map([
  ["Symbol", new Map([["B1", "±"], ["61", "α"]])],
  ["Wingdings", new Map([["FC", "✔"]])]
]);
async function modelContext(ctx: AdapterContext): Promise<DocumentModelContext> {
  const {DocumentBudget} = await import("safe-bash-docx-engine/pandoc-adapter");
  const l = ctx.limits;
  const signal = ctx.signal ?? new AbortController().signal;
  return {signal, budget: new DocumentBudget({compressedInput: l.compressedBytes, expandedPackage: l.expandedBytes,
    zipEntries: l.parts, xmlPartBytes: l.binaryBytes, xmlNodes: l.xmlNodes, xmlDepth: l.xmlDepth,
    retainedBytes: l.retainedBytes, serializedOutput: l.outputBytes, work: l.work,
    tableCells: l.tableCells, tableRows: l.tableRows, tableColumns: l.tableColumns}, signal, async () => ctx.cooperate())};
}
async function guarded<T>(ctx: AdapterContext, action: () => Promise<T>): Promise<T> {
  try {return await action();} catch (error) {
    if (error instanceof PandocError) throw error;
    const code = (error as {code?: string}).code;
    throw new PandocError(code === "cancelled" ? "E_CANCELLED" : code === "limit-exceeded" ? "E_LIMIT" : "E_PARSE",
      ctx.operation ?? "convert", error instanceof Error ? error.message : "Invalid DOCX", "docx");
  }
}
async function hyperlinkFieldTarget(instruction: string, ctx: AdapterContext): Promise<string | null> {
  const words: string[] = [];
  let position = 0;
  while (position < instruction.length) {
    await ctx.cooperate();
    if (" \t\r\n".includes(instruction[position]!)) {position++; continue;}
    if (words.length === 2) throw new PandocError("E_UNSUPPORTED_FEATURE", "read", "Unsupported DOCX HYPERLINK field arguments", "docx");
    const quoted = instruction[position] === '"';
    if (quoted && !words.length) throw new PandocError("E_PARSE", "read", "Malformed DOCX field name", "docx");
    if (quoted) position++;
    const start = position;
    while (position < instruction.length && (quoted ? instruction[position] !== '"' : !" \t\r\n".includes(instruction[position]!))) {
      await ctx.cooperate();
      if (instruction[position] === "\\" || instruction[position] === '"')
        throw new PandocError("E_UNSUPPORTED_FEATURE", "read", "Unsupported DOCX HYPERLINK field escape or switch", "docx");
      position++;
    }
    words.push(instruction.slice(start, position));
    // Other fields retain their stored result, as before; never evaluate their instructions.
    if (words.length === 1 && words[0]!.toUpperCase() !== "HYPERLINK") return null;
    if (quoted) {
      if (position === instruction.length || position + 1 < instruction.length && !" \t\r\n".includes(instruction[position + 1]!))
        throw new PandocError("E_PARSE", "read", "Malformed DOCX field instruction", "docx");
      position++;
    }
  }
  if (!words[1]) throw new PandocError("E_PARSE", "read", "Missing DOCX HYPERLINK field target", "docx");
  return words[1];
}
export const docxReader: ReaderCapability = {format: "docx", async read(input, ctx) {
  return guarded(ctx, async () => {
    const {Document: openDocument, Paragraph, NumberingGraph, numberingAttribute, numberingChild, modelText, activeModelChildren} = await import("safe-bash-docx-engine/pandoc-adapter");
    const {Hyperlink} = await import("safe-bash-docx-engine");
    const model = await openDocument(input.bytes, await modelContext(ctx));
    const warnedControls = new WeakSet<XmlElement>();
    // Project final revision text and cached wrappers without changing the stored document or block scope.
    function* contentChildren(node: XmlElement, part: string): IterableIterator<XmlElement> {
      const children = activeModelChildren(model.store, part);
      const pending = [children(node)[Symbol.iterator]()];
      while (pending.length) {
        ctx.checkpoint();
        const next = pending.at(-1)!.next();
        if (next.done) {pending.pop(); continue;}
        const child = next.value;
        if (child.namespace === node.namespace && ["smartTagPr", "customXmlPr", "del", "moveFrom"].includes(child.localName)) continue;
        if (child.namespace === node.namespace && (["smartTag", "fldSimple", "ins", "moveTo"].includes(child.localName) ||
            child.localName === "customXml" && ["p", "hyperlink"].includes(node.localName))) {
          ctx.charge("retainedBytes", 32);
          pending.push(children(child)[Symbol.iterator]());
          continue;
        }
        if (child.namespace !== node.namespace || child.localName !== "sdt") {yield child; continue;}
        const properties = children(child).find(n => n.namespace === node.namespace && n.localName === "sdtPr");
        if (properties && children(properties).some(n => n.namespace === node.namespace && n.localName === "dataBinding") && !warnedControls.has(child)) {
          ctx.charge("retainedBytes", 32);
          warnedControls.add(child);
          ctx.report({code: "W_RAW_CONTENT", operation: "read", format: "docx", location: part,
            message: "DOCX content-control binding omitted; stored cached content retained without refreshing the binding"});
        }
        const content = children(child).find(n => n.namespace === node.namespace && n.localName === "sdtContent");
        if (content) {
          ctx.charge("retainedBytes", 32);
          pending.push(children(content)[Symbol.iterator]());
        }
      }
    }
    function* blocks(node: XmlElement, part: string): IterableIterator<Paragraph | Table> {
      // Flow each text box after its anchor paragraph, using the selected MCE branch only.
      const pending = [{children: contentChildren(node, part), inParagraph: false}];
      while (pending.length) {
        ctx.checkpoint();
        const frame = pending.at(-1)!;
        const next = frame.children.next();
        if (next.done) {pending.pop(); continue;}
        const child = next.value;
        const word = child.namespace === node.namespace;
        let inParagraph = frame.inParagraph;
        if (!inParagraph && word && child.localName === "p") {
          yield model.store.paragraph(model.store.ref(part, child));
          inParagraph = true;
        } else if (!inParagraph && word && child.localName === "tbl") {
          yield model.store.table(model.store.ref(part, child));
          continue;
        } else if (inParagraph && word && child.localName === "txbxContent") inParagraph = false;
        else if (!inParagraph || !(word && ["r", "hyperlink", "pict"].includes(child.localName) ||
          child.namespace === "urn:schemas-microsoft-com:vml" && ["group", "shape", "rect", "roundrect", "textbox"].includes(child.localName))) continue;
        ctx.charge("retainedBytes", 64);
        pending.push({children: contentChildren(child, part), inParagraph});
      }
    }
    const child = (node: XmlElement | undefined, name: string, part = model.part.partname.toString()): XmlElement | undefined =>
      node && activeModelChildren(model.store, part)(node).find(value => value.namespace === node.namespace && value.localName === name);
    const value = (node: XmlElement | undefined, name: string) =>
      node?.attributes.find(a => a.namespace === node.namespace && a.localName === name)?.value;
    const symbolText = (node: XmlElement): string => {
      const font = value(node, "font"), char = value(node, "char");
      const code = char?.length === 4 ? char.toUpperCase() : undefined;
      const text = code !== undefined && (code.startsWith("F0") || code.startsWith("00"))
        ? symbols.get(font ?? "")?.get(code.slice(2)) : undefined;
      if (text === undefined) throw new PandocError("E_UNSUPPORTED_FEATURE", "read", "Unsupported DOCX symbol font or character", "docx");
      return text;
    };
    const section = child(child(model.store.xml(model.part.partname.toString()).root, "body"), "sectPr");
    const margins = child(section, "pgMar");
    const page = [value(child(section, "pgSz"), "w"), ...["left", "right", "gutter"].map(name => value(margins, name))];
    const textWidth = page.every(n => n !== undefined && Number.isFinite(Number(n)))
      ? Number(page[0]) - Number(page[1]) - Number(page[2]) - Number(page[3]) : 9360;
    const related = (kind: string) => {
      const edge = [...model.part.rels.values()].find(edge => !edge.is_external && edge.reltype.endsWith(`/${kind}`));
      return edge ? model.store.xml(edge.target_part.partname.toString()) : undefined;
    };
    const numberingXml = related("numbering");
    const numbering = numberingXml ? new NumberingGraph(numberingXml, related("styles")?.root, model.store.context.budget) : undefined;
    const definitions = new Map<number, {definition: ReturnType<InstanceType<typeof NumberingGraph>["resolve"]>; counters: (number | undefined)[]}>();
    const notes = new Map<string, ReturnType<typeof model.store.ref>>();
    const activeNotes = new Set<string>();
    const identifiers = new Map<string, number>();
    for (const edge of model.part.rels.values()) {
      ctx.checkpoint();
      if (edge.is_external) continue;
      const kind = ["footnote", "endnote"].find(kind => [
        `http://schemas.openxmlformats.org/officeDocument/2006/relationships/${kind}s`,
        `http://purl.oclc.org/ooxml/officeDocument/relationships/${kind}s`
      ].includes(edge.reltype));
      if (!kind) continue;
      const part = edge.target_part.partname.toString();
      const root = model.store.xml(part).root;
      for (const node of activeModelChildren(model.store, part)(root)) {
        ctx.checkpoint();
        if (node.namespace !== root.namespace || node.localName !== kind) continue;
        const id = node.attributes.find(a => a.namespace === root.namespace && a.localName === "id")?.value;
        const type = node.attributes.find(a => a.namespace === root.namespace && a.localName === "type")?.value;
        if (type && ["separator", "continuationSeparator", "continuationNotice"].includes(type)) continue;
        if (type && type !== "normal") throw new PandocError("E_UNSUPPORTED_FEATURE", "read", `Unsupported DOCX ${kind} type: ${type}`, "docx");
        if (id !== undefined) notes.set(`${kind}:${id}`, model.store.ref(part, node));
      }
    }
    // Only referenced bookmarks become anchors; unused Word navigation markers stay invisible.
    const bookmarks = new Set<string>();
    const mainPart = model.part.partname.toString();
    for (const ref of [model.store.ref(mainPart, model.store.xml(mainPart).root), ...notes.values()]) {
      const pending = [model.store.node(ref)];
      while (pending.length) {
        await ctx.cooperate();
        const node = pending.pop()!;
        if (node.localName === "hyperlink" && ["http://schemas.openxmlformats.org/wordprocessingml/2006/main", "http://purl.oclc.org/ooxml/wordprocessingml/main"].includes(node.namespace)) {
          const name = value(node, "anchor");
          const external = node.attributes.some(a => a.localName === "id" && ["http://schemas.openxmlformats.org/officeDocument/2006/relationships", "http://purl.oclc.org/ooxml/officeDocument/relationships"].includes(a.namespace));
          if (name && !external && !bookmarks.has(name)) {
            ctx.charge("references", 1); ctx.charge("retainedBytes", name.length * 2);
            bookmarks.add(name);
            // Generated heading IDs must not shadow explicit bookmark destinations.
            identifiers.set(name, 1);
          }
        }
        for (const child of contentChildren(node, ref.part)) {
          ctx.charge("retainedBytes", 8);
          pending.push(child);
        }
      }
    }
    const resources = new Map<string, Resource>();
    const paragraph = async (p: Paragraph): Promise<Block> => {
      const name = p.style?.name ?? "";
      if (name.toLowerCase() === "source code") return {t: "CodeBlock", c: [attr, modelText(p.store.node(p.ref), node => {
        const children: XmlElement[] = [];
        for (const child of contentChildren(node, p.ref.part)) {
          ctx.charge("retainedBytes", 8);
          if (child.namespace === node.namespace && child.localName === "sym") {
            ctx.charge("retainedBytes", 128);
            children.push({...child, localName: "t", text: symbolText(child)});
          } else children.push(child);
        }
        return children;
      })]};
      const onlyChild = (node: XmlElement | undefined, name: string, namespace = node?.namespace): XmlElement | undefined => {
        if (!node) return undefined;
        const children = activeModelChildren(p.store, p.ref.part)(node);
        return children.length === 1 && children[0]!.namespace === namespace && children[0]!.localName === name ? children[0] : undefined;
      };
      const node = p.store.node(p.ref);
      const rectangle = onlyChild(onlyChild(onlyChild(node, "r"), "pict"), "rect", "urn:schemas-microsoft-com:vml");
      if (onlyChild(onlyChild(onlyChild(node, "pPr"), "pBdr"), "bottom") || rectangle &&
          !activeModelChildren(p.store, p.ref.part)(rectangle).some(child => child.namespace === rectangle.namespace && child.localName === "textbox"))
        return {t: "HorizontalRule"};
      const inlines: Inline[] = [];
      let field: {start: number; instructions: string[]; target: string | null | undefined} | undefined;
      for (const child of contentChildren(node, p.ref.part)) {
        ctx.checkpoint();
        if (mathNamespaces.has(child.namespace)) {
          inlines.push(...await readDocxMath(child, ctx, activeModelChildren(p.store, p.ref.part)));
          continue;
        }
        if (child.namespace !== node.namespace) continue;
        if (child.localName === "bookmarkStart") {
          const name = value(child, "name");
          if (name && bookmarks.delete(name)) inlines.push({t: "Span", c: [[name, [], []], []]});
        }
        if (child.localName !== "r" && child.localName !== "hyperlink") continue;
        const hyperlink = child.localName === "hyperlink" ? new Hyperlink(p.store, p.store.ref(p.ref.part, child)) : undefined;
        if (hyperlink && field) throw new PandocError("E_UNSUPPORTED_FEATURE", "read", "Nested DOCX field hyperlinks are unsupported", "docx");
        const runs = hyperlink ? contentChildren(child, p.ref.part) : [child];
        const content: Inline[] = [];
        for (const runNode of runs) {
          ctx.checkpoint();
          if (mathNamespaces.has(runNode.namespace)) {
            content.push(...await readDocxMath(runNode, ctx, activeModelChildren(p.store, p.ref.part)));
            continue;
          }
          if (runNode.namespace !== child.namespace || runNode.localName !== "r") continue;
          const run = p.store.run(p.store.ref(p.ref.part, runNode));
          const children = activeModelChildren(run.store, run.ref.part);
          const node = run.store.node(run.ref);
          const style = run.style;
          const properties = children(node).find(n => n.namespace === node.namespace && n.localName === "rPr");
          const styleId = value(properties && children(properties).find(n => n.namespace === node.namespace && n.localName === "rStyle"), "val");
          // Unknown or absent references may resolve to the model's default style.
          const styleFont = styleId && style?.style_id === styleId ? style.font : undefined;
          let text = "";
          const flush = async () => {
            if (!text) return;
            let inlines: Inline[] = style?.style_id === "VerbatimChar"
              ? [{t: "Code", c: [attr, text]}]
              : await literalInlines(text, ctx);
            const font = run.font;
            if (font.underline) inlines = [{t: "Underline", c: inlines}];
            if (font.superscript) inlines = [{t: "Superscript", c: inlines}];
            else if (font.subscript) inlines = [{t: "Subscript", c: inlines}];
            if (font.strike || font.double_strike) inlines = [{t: "Strikeout", c: inlines}];
            if (font.small_caps) inlines = [{t: "SmallCaps", c: inlines}];
            if (font.bold ?? styleFont?.bold) inlines = [{t: "Strong", c: inlines}];
            if (font.italic ?? styleFont?.italic) inlines = [{t: "Emph", c: inlines}];
            content.push(...inlines);
            text = "";
          };
          for (const child of children(node)) {
            ctx.checkpoint();
            if (child.namespace === node.namespace && child.localName === "instrText") {
              if (!field || field.target !== undefined) throw new PandocError("E_PARSE", "read", "Misplaced DOCX field instruction", "docx");
              // Account for the fragment list, joined instruction and parsed target.
              ctx.charge("retainedBytes", 16 + child.text.length * 4);
              field.instructions.push(child.text);
              continue;
            }
            if (child.namespace === node.namespace && child.localName === "fldChar") {
              await flush();
              if (hyperlink || children(child).length) throw new PandocError("E_UNSUPPORTED_FEATURE", "read", "Unsupported DOCX field content", "docx");
              inlines.push(...content);
              content.length = 0;
              const type = value(child, "fldCharType");
              if (type === "begin") {
                if (field) throw new PandocError("E_UNSUPPORTED_FEATURE", "read", "Nested DOCX fields are unsupported", "docx");
                ctx.charge("retainedBytes", 64);
                field = {start: inlines.length, instructions: [], target: undefined};
              } else if (type === "separate" && field && field.target === undefined && inlines.length === field.start) {
                field.target = await hyperlinkFieldTarget(field.instructions.join(""), ctx);
                field.instructions.length = 0;
              } else if (type === "end" && field && field.target !== undefined) {
                if (field.target !== null) {
                  ctx.charge("references", 1);
                  ctx.charge("retainedBytes", 64 + (inlines.length - field.start) * 8);
                  const label = inlines.splice(field.start);
                  inlines.push({t: "Link", c: [attr, label, [field.target, ""]]});
                }
                field = undefined;
              } else throw new PandocError("E_PARSE", "read", "Malformed DOCX field boundaries or instruction content", "docx");
              continue;
            }
            if (child.namespace === node.namespace && (child.localName === "footnoteReference" || child.localName === "endnoteReference")) {
              await flush();
              const kind = child.localName === "footnoteReference" ? "footnote" : "endnote";
              const id = child.attributes.find(a => a.namespace === node.namespace && a.localName === "id")?.value ?? "";
              const key = `${kind}:${id}`;
              const ref = notes.get(key);
              if (!ref || activeNotes.has(key)) throw new PandocError("E_PARSE", "read", `Invalid DOCX ${kind} reference: ${id}`, "docx");
              activeNotes.add(key);
              const noteBlocks = await readBlocks(blocks(model.store.node(ref), ref.part));
              activeNotes.delete(key);
              // Word separates the automatic note marker from its text with whitespace.
              const first = noteBlocks[0];
              if (first?.t === "Para") {
                let start = 0;
                while (first.c[start]?.t === "Space") start++;
                noteBlocks[0] = {...first, c: first.c.slice(start)};
              }
              content.push({t: "Note", c: noteBlocks});
            } else if (child.namespace === node.namespace && child.localName === "drawing") {
              await flush();
              const strict = node.namespace === "http://purl.oclc.org/ooxml/wordprocessingml/main";
              const drawingNamespace = strict ? "http://purl.oclc.org/ooxml/drawingml/main" : "http://schemas.openxmlformats.org/drawingml/2006/main";
              const wordDrawingNamespace = strict ? "http://purl.oclc.org/ooxml/drawingml/wordprocessingDrawing" : "http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing";
              const relationshipNamespace = strict ? "http://purl.oclc.org/ooxml/officeDocument/relationships" : "http://schemas.openxmlformats.org/officeDocument/2006/relationships";
              const descendants: XmlElement[] = [];
              const pending = [child];
              while (pending.length) {
                ctx.checkpoint();
                const current = pending.pop()!;
                descendants.push(current);
                const nested = children(current);
                for (let index = nested.length - 1; index >= 0; index--) pending.push(nested[index]!);
              }
              const properties = descendants.find(n => n.namespace === wordDrawingNamespace && n.localName === "docPr");
              const extent = descendants.find(n => n.namespace === wordDrawingNamespace && n.localName === "extent");
              const attribute = (n: XmlElement | undefined, name: string) => n?.attributes.find(a => a.namespace === "" && a.localName === name)?.value;
              for (const blip of descendants.filter(n => n.namespace === drawingNamespace && n.localName === "blip")) {
                const embed = blip.attributes.find(a => a.namespace === relationshipNamespace && a.localName === "embed")?.value;
                if (!embed) continue;
                ctx.charge("images", 1);
                const edge = run.store.part(run.ref.part).rels.get(embed);
                if (!edge || edge.is_external || edge.reltype !== `${relationshipNamespace}/image`) throw new PandocError("E_PARSE", "read", "Invalid DOCX image relationship", "docx");
                const part = edge.target_part;
                const path = part.partname.toString();
                const id = path.startsWith("/word/") ? path.slice(6) : path.slice(1);
                if (!resources.has(id)) {
                  const bytes = part.blob;
                  ctx.charge("retainedBytes", bytes.length);
                  resources.set(id, {id, bytes});
                }
                const dimensions: [string, string][] = [];
                for (const [name, axis] of [["width", "cx"], ["height", "cy"]] as const) {
                  const emu = Number(attribute(extent, axis));
                  if (Number.isFinite(emu) && emu > 0) {
                    const inches = emu / 914400;
                    dimensions.push([name, `${Number.isInteger(inches) ? inches.toFixed(1) : inches}in`]);
                  }
                }
                content.push({t: "Image", c: [["", [], dimensions], await literalInlines(attribute(properties, "descr") ?? "", ctx), [id, attribute(properties, "title") ?? ""]]});
              }
            } else if (child.namespace === node.namespace) text += child.localName === "sym" ? symbolText(child) : modelText(child, children);
          }
          await flush();
        }
        if (hyperlink) inlines.push({t: "Link", c: [attr, content, [hyperlink.url || (hyperlink.fragment ? `#${hyperlink.fragment}` : ""), numberingAttribute(child, "tooltip") ?? ""]]});
        else inlines.push(...content);
      }
      if (field) throw new PandocError("E_UNSUPPORTED_FEATURE", "read", "Unclosed or cross-paragraph DOCX field is unsupported", "docx");
      const level = name.startsWith("Heading ") ? Number(name.slice(8)) : 0;
      if (!inlines.length) {
        const node = p.store.node(p.ref);
        const runs = node.children.filter(n => n.namespace === node.namespace && n.localName === "r");
        if (runs.length === 1 && numberingChild(runs[0], "pict")?.children.some(rect =>
          rect.namespace === "urn:schemas-microsoft-com:vml" && rect.localName === "rect" && rect.attributes.some(a =>
            a.namespace === "urn:schemas-microsoft-com:office:office" && a.localName === "hr" && ["t", "true", "1"].includes(a.value))))
          return {t: "HorizontalRule"};
      }
      if (level >= 1 && level <= 6) {
        const base = headingText(inlines, ctx).normalize("NFC").toLowerCase().replace(/[^\p{L}\p{N}\s._-]/gu, "")
          .replace(/^[^\p{L}]*/u, "").trimEnd().replace(/\s+/gu, "-") || "section";
        let id = base, suffix = identifiers.get(base) ?? 0;
        if (suffix) {
          do {ctx.checkpoint(); id = `${base}-${suffix++}`;} while (identifiers.has(id));
          identifiers.set(base, suffix);
        }
        ctx.charge("references", 1); ctx.charge("retainedBytes", id.length * 2);
        identifiers.set(id, 1);
        return {t: "Header", c: [level, [id, [], []], inlines]};
      }
      return {t: "Para", c: inlines};
    };
    type ListFrame = {id: number; level: number; indent: number; items: Block[][]};
    const appendParagraph = async (p: Paragraph, blocks: Block[], stack: ListFrame[], inCell = false) => {
      const block = await paragraph(p);
      const node = p.store.node(p.ref);
      if (!numbering && Number(numberingAttribute(numberingChild(numberingChild(numberingChild(node, "pPr"), "numPr"), "numId")) ?? 0)) throw new PandocError("E_PARSE", "read", "Missing DOCX numbering definitions", "docx");
      numbering?.project(node);
      const binding = numbering?.paragraph(node);
      if (!binding || !numbering) {
        const indent = p.paragraph_format.left_indent?.twips ?? 0;
        const quote = p.style?.style_id === "BlockText" || p.style?.name?.toLowerCase() === "block text";
        // A continuation aligns with an active item's text, possibly after a nested list.
        // Explicit quotes and unrelated indentation must still end the list group.
        if (!quote && indent > 0) {
          for (let i = stack.length - 1; i >= 0; i--) {
            ctx.checkpoint();
            if (stack[i]!.indent !== indent) continue;
            stack.length = i + 1;
            stack[i]!.items.at(-1)!.push(block);
            return;
          }
        }
        stack.length = 0;
        if (quote || indent > 0) {
          const previous = blocks.at(-1);
          if (previous?.t === "BlockQuote") blocks[blocks.length - 1] = {t: "BlockQuote", c: [...previous.c, block]};
          else blocks.push({t: "BlockQuote", c: [block]});
        } else if (block.t !== "Para") blocks.push(block);
        else if (block.c.length) blocks.push(inCell && p.style?.style_id === "Compact" ? {t: "Plain", c: block.c} : block);
        return;
      }
      const {id, level} = binding;
      let state = definitions.get(id);
      if (!state) {
        ctx.charge("retainedBytes", 192);
        state = {definition: numbering.resolve(id), counters: new Array<number | undefined>(9)};
        definitions.set(id, state);
      }
      const {definition, counters} = state;
      const properties = definition.levels.get(level);
      if (!properties) throw new PandocError("E_PARSE", "read", "Missing DOCX numbering level", "docx");
      const value = (name: string) => numberingAttribute(numbering.child(properties, name));
      const start = counters[level] ?? Number(numberingAttribute(definition.starts.get(level)) ?? value("start") ?? 1);
      if (!Number.isSafeInteger(start)) throw new PandocError("E_LIMIT", "read", "DOCX list counter exceeds safe integer range", "docx");
      counters[level] = start + 1;
      // Counters belong to the numbering instance, not the current contiguous list block.
      // A higher-level item resets descendants unless lvlRestart explicitly disables it.
      for (let nested = level + 1; nested < counters.length; nested++) {
        const restart = Number(numberingAttribute(numbering.child(definition.levels.get(nested), "lvlRestart")) ?? nested);
        if (level < restart) counters[nested] = undefined;
      }
      while (stack.length && stack.at(-1)!.level > level) stack.pop();
      if (stack.at(-1)?.level === level && stack.at(-1)!.id !== id) stack.pop();
      const indentation = numbering.child(numbering.child(properties, "pPr"), "ind");
      const indent = p.paragraph_format.left_indent?.twips ??
        Number(numberingAttribute(indentation, "start") ?? numberingAttribute(indentation, "left") ?? 0);
      if (stack.at(-1)?.level !== level) {
        const format = value("numFmt");
        const items: Block[][] = [];
        let list: Block;
        if (format === "bullet") list = {t: "BulletList", c: items};
        else {
          const styles = {decimal: "Decimal", lowerLetter: "LowerAlpha", upperLetter: "UpperAlpha", lowerRoman: "LowerRoman", upperRoman: "UpperRoman"} as const;
          const style = styles[format as keyof typeof styles];
          if (!style) throw new PandocError("E_UNSUPPORTED_FEATURE", "read", "Unsupported DOCX numbering format", "docx");
          const marker = value("lvlText") ?? "";
          const delimiter = marker.startsWith("(") && marker.endsWith(")") ? "TwoParens" : marker.endsWith(")") ? "OneParen" : "Period";
          list = {t: "OrderedList", c: [[start, style, delimiter], items]};
        }
        const parent = stack.at(-1);
        (parent ? parent.items.at(-1)! : blocks).push(list);
        stack.push({id, level, indent, items});
      } else stack.at(-1)!.indent = indent;
      stack.at(-1)!.items.push([block.t === "Para" && p.style?.style_id === "Compact" ? {t: "Plain", c: block.c} : block]);
    };
    const readTable = async (table: Table): Promise<Block> => {
      const grid = table.grid();
      // The Word reader reserves 10 twips between columns; a missing page layout defaults to 6.5 inches.
      const available = (Number.isFinite(textWidth) ? textWidth : 9360) - 10 * (grid.columns.length - 1);
      const widths = grid.columns.map(col => (Number(numberingAttribute(col, "w")) || 0) / available);
      const scale = Math.max(1, widths.reduce((sum, n) => sum + n, 0));
      const look = numberingChild(numberingChild(table.store.node(table.ref), "tblPr"), "tblLook");
      const firstRow = numberingAttribute(look, "firstRow");
      const firstHeader = firstRow === undefined ? !!(parseInt(numberingAttribute(look) ?? "", 16) & 32) : firstRow === "1";
      const head: Row[] = [], body: Row[] = [];
      let previousHeader = false;
      for (const [r, row] of grid.rows.entries()) {
        const cells: Row[1][number][] = [];
        for (const [c, owner] of grid.slots[r]!.entries()) {
          if (!owner || owner.row !== r || owner.column !== c) continue;
          await ctx.cooperate();
          const cell = table.logicalCell(grid.original(owner.node));
          const content: Block[] = [], group: ListFrame[] = [];
          let align: Alignment = "AlignDefault", first = true;
          for (const item of blocks(cell.store.node(cell.ref), cell.ref.part)) {
            if (item instanceof Paragraph) {
              const node = item.store.node(item.ref);
              if (first) {
                const jc = numberingAttribute(numberingChild(numberingChild(node, "pPr"), "jc"));
                align = jc === "right" ? "AlignRight" : jc === "center" ? "AlignCenter" : jc === "left" || jc === "both" ? "AlignLeft" : "AlignDefault";
              }
              await appendParagraph(item, content, group, true);
            } else {
              group.length = 0;
              content.push(await readTable(item));
            }
            first = false;
          }
          if (content.length === 1 && content[0]!.t === "Para") content[0] = {t: "Plain", c: content[0]!.c};
          cells.push([attr, align, owner.rowSpan, owner.columnSpan, content]);
        }
        const header = numberingChild(numberingChild(row, "trPr"), "tblHeader");
        const isHeader: boolean = r === 0 && firstHeader || !!header && !["0", "false", "off"].includes(numberingAttribute(header) ?? "1") ||
          previousHeader && grid.slots[r]!.some(owner => owner && owner.row < r);
        if (isHeader && !head.length) {for (const prior of body) head.push(prior); body.length = 0;}
        (isHeader ? head : body).push([attr, cells]);
        previousHeader = isHeader;
      }
      const firstCell = (head[0] ?? body[0])?.[1][0];
      return {t: "Table", c: [attr, [null, []], widths.map((w, i) => [firstCell && i < firstCell[3] ? firstCell[1] : "AlignDefault", w ? {t: "ColWidth", c: w / scale} : {t: "ColWidthDefault"}]),
        [attr, head], [[attr, 0, [], body]], [attr, []]]};
    };
    const readBlocks = async (items: Iterable<Paragraph | Table>): Promise<Block[]> => {
      const blocks: Block[] = [];
      const stack: ListFrame[] = [];
      for (const item of items) {
        await ctx.cooperate();
        if (item instanceof Paragraph) await appendParagraph(item, blocks, stack);
        else {
          stack.length = 0;
          blocks.push(await readTable(item));
        }
      }
      return blocks;
    };
    const body = child(model.store.xml(mainPart).root, "body");
    return {blocks: body ? await readBlocks(blocks(body, mainPart)) : [], metadata: {}, resources: [...resources.values()]};
  });
}};
export const docxWriter = rustDocumentWriter("docx");
