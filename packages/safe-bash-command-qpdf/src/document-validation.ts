import { dictGet, type PdfDocument, type PdfRetainedDocument } from "@poe-code/pdf-ast";

export class QpdfInvalidDocument extends Error {}

export function qpdfDocumentError(document: PdfDocument): string | undefined {
  const catalog = document.cos.resolveDict(document.cos.rootRef);
  if (!catalog || (document.cos.revisions.length > 0 && dictGet(document.cos.revisions[0]!.trailer, "Root")?.kind !== "ref")) {
    return "unable to find /Root dictionary";
  }
  if (!document.cos.resolveDict(dictGet(catalog, "Pages"))) return "unable to find page tree";
  if (document.cos.revisions.length === 0 && document.getPageCount() === 0) return "unable to find any pages while recovering damaged file";
}

export async function retainedQpdfDocumentError(document: PdfRetainedDocument): Promise<string | undefined> {
  const root = await document.lookup(document.crossReference.rootRef);
  if (root?.value.kind !== "dict" || (document.crossReference.revisionCount > 0 && dictGet(document.crossReference.trailer, "Root")?.kind !== "ref")) {
    return "unable to find /Root dictionary";
  }
  const pages = await document.lookup(dictGet(root.value, "Pages"));
  if (pages?.value.kind !== "dict" || pages.stream) return "unable to find page tree";
  if (document.crossReference.revisionCount === 0) {
    for await (const page of document.pages()) { void page; return; }
    return "unable to find any pages while recovering damaged file";
  }
}
