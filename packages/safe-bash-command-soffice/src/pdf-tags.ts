import { cosArray, cosDict, cosName, cosNumber, cosString, dictGet, dictSet, parseContentOperators, type PdfContentNode, type PdfDocument, type PdfPage } from "@poe-code/pdf-ast";
import { pdfaPart } from "./pdfa.js";

export function useTaggedPdf(filterOptions?: string): boolean {
  if (pdfaPart(filterOptions)) return true;
  if (!filterOptions?.trim().startsWith("{")) return false;
  try {
    const options = JSON.parse(filterOptions);
    if (Object.keys(options).length === 0) return true;
    const option = options.UseTaggedPDF;
    const value = option && typeof option === "object" ? option.value : option;
    return value === true || value === "true";
  } catch { return false; }
}

/** The buffered writer merges wrapped lines into one marked paragraph per page. */
export class PdfParagraphTags {
  private previous: {page: PdfPage; block: number; node: Extract<PdfContentNode, {kind: "marked-content"}>} | undefined;
  add(page: PdfPage, block: number, level: number | "Figure", start: number, alt?: string): void {
    const content = page.getContentAst();
    // Drawing isolates the saved tree in a group; lift wrappers containing only
    // already-isolated groups/tags so paragraph identities and offsets survive.
    while (content[0]?.kind === "graphics-group" && content[0].ops.length &&
      content[0].ops.every(node => node.kind === "graphics-group" || node.kind === "marked-content"))
      content.splice(0, 1, ...content[0].ops);
    if (this.previous?.page === page && this.previous.block === block) {
      // Keep intervening line backgrounds/borders in their original paint order.
      this.previous.node.children.push(...content.splice(content.indexOf(this.previous.node) + 1));
    }
    else {
      const mcid = this.previous?.page === page ? this.previous.node.mcid! + 1 : 0;
      const properties = cosDict({MCID: cosNumber(mcid)});
      const node: Extract<PdfContentNode, {kind: "marked-content"}> = {
        kind: "marked-content", tag: level === "Figure" ? level : level ? `H${Math.min(level, 6)}` : "P", children: content.splice(start),
        mcid, properties
      };
      if (alt) {
        const bytes = new Uint8Array(2 + alt.length * 2), view = new DataView(bytes.buffer);
        view.setUint16(0, 0xfeff);
        for (let index = 0; index < alt.length; index++) view.setUint16(2 + index * 2, alt.charCodeAt(index));
        dictSet(properties, "Alt", cosString(bytes));
      }
      content.push(node);
      this.previous = {page, block, node};
    }
    page.setContentAst(content);
  }
  wrap(page: PdfPage, role: "Table" | "TR" | "TD", start: number, colSpan = 1): void {
    const content = page.getContentAst();
    // Drawing isolates the saved tree in a group; lift wrappers containing only
    // already-isolated groups/tags so paragraph identities and offsets survive.
    while (content[0]?.kind === "graphics-group" && content[0].ops.length &&
      content[0].ops.every(node => node.kind === "graphics-group" || node.kind === "marked-content"))
      content.splice(0, 1, ...content[0].ops);
    content.push({kind: "marked-content", tag: role, children: content.splice(start),
      ...(colSpan > 1 ? {properties: cosDict({ColSpan: cosNumber(colSpan)})} : {})});
    page.setContentAst(content);
  }
}

/** Build against final page identities, after ordered/repeated PageRange copies. */
export function writePdfStructure(pdf: PdfDocument): void {
  const cos = pdf.cos, root = cos.allocateObject(cosDict({Type: cosName("StructTreeRoot")}));
  const children = cosArray([]), parents = cosArray([]);
  const document = cos.allocateObject(cosDict({Type: cosName("StructElem"), S: cosName("Document"), P: root, K: children}));
  for (let index = 0; index < pdf.pageCount; index++) {
    const page = pdf.getPage(index), entries = cosArray([]);
    const stack = [{ref: document, children}];
    for (const command of parseContentOperators(page.getRawContentStream())) {
      if (command.operator === "EMC") { stack.pop(); continue; }
      if (command.operator !== "BDC" && command.operator !== "BMC") continue;
      const tag = command.operands[0], properties = command.operands[1];
      const mcid = properties?.kind === "dict" ? dictGet(properties, "MCID") : undefined;
      const parent = stack[stack.length - 1]!;
      if (tag?.kind !== "name" || !(mcid?.kind === "number" || ["Table", "TR", "TD"].includes(tag.decoded))) { stack.push(parent); continue; }
      const kids = cosArray([]), colSpan = properties?.kind === "dict" ? dictGet(properties, "ColSpan") : undefined;
      const alt = properties?.kind === "dict" ? dictGet(properties, "Alt") : undefined;
      const ref = cos.allocateObject(cosDict({Type: cosName("StructElem"), S: tag, P: parent.ref, Pg: page.ref,
        K: mcid?.kind === "number" ? mcid : kids, ...(alt ? {Alt: alt} : {}),
        ...(colSpan?.kind === "number" ? {A: cosDict({O: cosName("Table"), ColSpan: colSpan})} : {})}));
      if (mcid?.kind === "number") entries.items[mcid.value] = ref;
      parent.children.items.push(ref);
      stack.push({ref, children: kids});
    }
    dictSet(page.pageDict, "StructParents", cosNumber(index));
    parents.items.push(cosNumber(index), entries);
  }
  cos.setObject(root.objectNumber, cosDict({Type: cosName("StructTreeRoot"), K: cosArray([document]),
    ParentTree: cos.allocateObject(cosDict({Nums: parents})), ParentTreeNextKey: cosNumber(pdf.pageCount)}));
  const catalog = cos.resolveDict(cos.rootRef)!;
  dictSet(catalog, "StructTreeRoot", root);
  dictSet(catalog, "MarkInfo", cosDict({Marked: {kind: "boolean", value: true}}));
}
