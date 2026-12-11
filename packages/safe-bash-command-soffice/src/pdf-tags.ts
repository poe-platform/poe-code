import { cosArray, cosDict, cosName, cosNumber, cosString, dictGet, dictSet, parseContentOperators, type PdfContentNode, type PdfDocument, type PdfPage } from "@poe-code/pdf-ast";
import { usePdfa } from "./pdfa.js";

export function useTaggedPdf(filterOptions?: string): boolean {
  if (usePdfa(filterOptions)) return true;
  if (!filterOptions?.trim().startsWith("{")) return false;
  try {
    const option = JSON.parse(filterOptions).UseTaggedPDF;
    const value = option && typeof option === "object" ? option.value : option;
    return value === true || value === "true";
  } catch { return false; }
}

/** The buffered writer merges wrapped lines into one marked paragraph per page. */
export class PdfParagraphTags {
  private previous: {page: PdfPage; block: number; node: Extract<PdfContentNode, {kind: "marked-content"}>} | undefined;
  add(page: PdfPage, block: number, level: number | "Figure", start: number, alt?: string): void {
    const content = page.getContentAst();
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
}

/** Build against final page identities, after ordered/repeated PageRange copies. */
export function writePdfStructure(pdf: PdfDocument): void {
  const cos = pdf.cos, root = cos.allocateObject(cosDict({Type: cosName("StructTreeRoot")}));
  const children = cosArray([]), parents = cosArray([]);
  const document = cos.allocateObject(cosDict({Type: cosName("StructElem"), S: cosName("Document"), P: root, K: children}));
  for (let index = 0; index < pdf.pageCount; index++) {
    const page = pdf.getPage(index), entries = cosArray([]);
    for (const command of parseContentOperators(page.getRawContentStream())) {
      const tag = command.operands[0], properties = command.operands[1];
      const mcid = properties?.kind === "dict" ? dictGet(properties, "MCID") : undefined;
      if (command.operator === "BDC" && tag?.kind === "name" && mcid?.kind === "number") {
        const alt = properties?.kind === "dict" ? dictGet(properties, "Alt") : undefined;
        const ref = cos.allocateObject(cosDict({Type: cosName("StructElem"), S: tag, P: document, Pg: page.ref, K: mcid, ...(alt ? {Alt: alt} : {})}));
        entries.items.push(ref); children.items.push(ref);
      }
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
