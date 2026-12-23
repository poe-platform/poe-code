import { cosArray, cosDict, cosName, cosNumber, cosString, dictGet, dictSet, parseContentOperators, serializeCosNodeBytes, type PdfCosDict, type PdfCosRef, type PdfContentNode, type PdfDocument, type PdfPage } from "@poe-code/pdf-ast";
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
  beginLink(page: PdfPage): number {
    const content = page.getContentAst();
    while (content[0]?.kind === "graphics-group" && content[0].ops.length &&
      content[0].ops.every(node => node.kind === "graphics-group" || node.kind === "marked-content"))
      content.splice(0, 1, ...content[0].ops);
    page.setContentAst(content);
    return content.length;
  }
  endLink(page: PdfPage, start: number): PdfCosDict {
    const content = page.getContentAst();
    while (content[0]?.kind === "graphics-group" && content[0].ops.length &&
      content[0].ops.every(node => node.kind === "graphics-group" || node.kind === "marked-content"))
      content.splice(0, 1, ...content[0].ops);
    const properties = cosDict({});
    content.push({kind: "marked-content", tag: "Link", properties, children: content.splice(start)});
    page.setContentAst(content);
    return properties;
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
  const annotationParents = cosArray([]), encoder = new TextEncoder();
  let nextParent = pdf.pageCount;
  for (let index = 0; index < pdf.pageCount; index++) {
    const page = pdf.getPage(index), entries = cosArray([]), output: Uint8Array[] = [];
    const annotations = cos.resolveArray(dictGet(page.pageDict, "Annots"));
    if (annotations) dictSet(page.pageDict, "Annots", cosArray([...annotations.items]));
    type Element = {ref: PdfCosRef; children: ReturnType<typeof cosArray>; tag?: string; marked?: boolean};
    const stack: {element: Element; own: boolean}[] = [{element: {ref: document, children}, own: false}];
    const linkOwners = new Map<number, Element>();
    const emit = (operator: string, operands: Parameters<typeof serializeCosNodeBytes>[0][] = []) => {
      for (const operand of operands) output.push(serializeCosNodeBytes(operand), encoder.encode(" "));
      output.push(encoder.encode(operator + "\n"));
    };
    const mark = (element: Element) => {
      const mcid = cosNumber(entries.items.length);
      entries.items.push(element.ref); element.children.items.push(mcid);
      emit("BDC", [cosName(element.tag!), cosDict({MCID: mcid})]);
    };
    for (const command of parseContentOperators(page.getRawContentStream())) {
      if (command.operator === "EMC") {
        const frame = stack.pop()!;
        emit("EMC");
        const parent = stack[stack.length - 1]?.element;
        if (frame.own && frame.element.tag === "Link" && parent?.marked) mark(parent);
        continue;
      }
      if (command.operator !== "BDC" && command.operator !== "BMC") { emit(command.operator, command.operands); continue; }
      const tag = command.operands[0], properties = command.operands[1];
      const mcid = properties?.kind === "dict" ? dictGet(properties, "MCID") : undefined;
      const parent = stack[stack.length - 1]!.element;
      if (tag?.kind !== "name" || !(mcid?.kind === "number" || ["Link", "Table", "TR", "TD"].includes(tag.decoded))) {
        stack.push({element: parent, own: false}); emit(command.operator, command.operands); continue;
      }
      const annotationIndex = properties?.kind === "dict" ? dictGet(properties, "SofficeLink") : undefined;
      if (tag.decoded === "Link" && parent.marked) emit("EMC");
      const previous = annotationIndex?.kind === "number" ? linkOwners.get(annotationIndex.value) : undefined;
      if (previous) { mark(previous); stack.push({element: previous, own: true}); continue; }
      const kids = cosArray([]), colSpan = properties?.kind === "dict" ? dictGet(properties, "ColSpan") : undefined;
      const alt = properties?.kind === "dict" ? dictGet(properties, "Alt") : undefined;
      const ref = cos.allocateObject(cosDict({Type: cosName("StructElem"), S: tag, P: parent.ref, Pg: page.ref,
        K: kids, ...(alt ? {Alt: alt} : {}),
        ...(colSpan?.kind === "number" ? {A: cosDict({O: cosName("Table"), ColSpan: colSpan})} : {})}));
      const element: Element = {ref, children: kids, tag: tag.decoded, marked: mcid?.kind === "number" || tag.decoded === "Link"};
      parent.children.items.push(ref);
      if (element.marked) mark(element);
      else emit(command.operator, command.operands);
      if (annotationIndex?.kind === "number") {
        const annotations = cos.resolveArray(dictGet(page.pageDict, "Annots"));
        const sourceRef = annotations?.items[annotationIndex.value];
        const source = sourceRef && cos.resolveDict(sourceRef);
        if (source && annotations) {
          // Repeated PageRange copies can share the original annotation object.
          // Each output page needs its own annotation and structure parent.
          const annotation = cosDict({});
          for (const {key, value} of source.entries) dictSet(annotation, key.decoded, value);
          const annotationRef = cos.allocateObject(annotation);
          annotations.items[annotationIndex.value] = annotationRef;
          kids.items.push(cosDict({Type: cosName("OBJR"), Obj: annotationRef}));
          dictSet(annotation, "StructParent", cosNumber(nextParent));
          annotationParents.items.push(cosNumber(nextParent++), ref);
          linkOwners.set(annotationIndex.value, element);
        }
      }
      stack.push({element, own: true});
    }
    // Keep the established scalar K representation for single content items.
    for (const ref of entries.items) {
      const element = cos.resolveDict(ref)!;
      const kids = cos.resolveArray(dictGet(element, "K"));
      if (kids?.items.length === 1) dictSet(element, "K", kids.items[0]!);
    }
    const bytes = new Uint8Array(output.reduce((length, chunk) => length + chunk.length, 0));
    let offset = 0;
    for (const chunk of output) {bytes.set(chunk, offset); offset += chunk.length;}
    page.setRawContentStream(bytes);
    dictSet(page.pageDict, "StructParents", cosNumber(index));
    parents.items.push(cosNumber(index), entries);
  }
  parents.items.push(...annotationParents.items);
  cos.setObject(root.objectNumber, cosDict({Type: cosName("StructTreeRoot"), K: cosArray([document]),
    ParentTree: cos.allocateObject(cosDict({Nums: parents})), ParentTreeNextKey: cosNumber(nextParent)}));
  const catalog = cos.resolveDict(cos.rootRef)!;
  dictSet(catalog, "StructTreeRoot", root);
  dictSet(catalog, "MarkInfo", cosDict({Marked: {kind: "boolean", value: true}}));
}
