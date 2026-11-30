import { PdfDocument } from "@poe-code/pdf-ast";

export function applyPdfFilter(bytes: Uint8Array, filterOptions?: string): Uint8Array {
  if (filterOptions?.trim().startsWith("{")) {
    try {
      const parsedFilter = JSON.parse(filterOptions) as Record<string, { value?: unknown } | unknown>;
      const unwrap = (k: string) => {
        const v = parsedFilter[k];
        return v && typeof v === "object" && "value" in v ? (v as { value: unknown }).value : v;
      };
      let pdfDoc = PdfDocument.load(bytes);
      const pageRangeVal = unwrap("PageRange");
      if (typeof pageRangeVal === "string" && pageRangeVal.trim().length > 0) {
        const [startStr, endStr] = pageRangeVal.trim().split("-");
        const startPage = Math.max(1, Number(startStr) || 1);
        const endPage = Math.min(pdfDoc.pageCount, Number(endStr ?? startStr) || startPage);
        const indices: number[] = [];
        for (let p = startPage; p <= endPage; p++) indices.push(p - 1);
        if (indices.length > 0 && indices.length < pdfDoc.pageCount) {
          const filteredDoc = PdfDocument.create();
          filteredDoc.copyPagesFrom(pdfDoc, indices);
          pdfDoc = filteredDoc;
        }
      }
      const verVal = unwrap("SelectPdfVersion");
      if (typeof verVal === "number") {
        if (verVal === 15) pdfDoc.setVersion("1.5");
        else if (verVal === 16) pdfDoc.setVersion("1.6");
        else if (verVal === 17) pdfDoc.setVersion("1.7");
        else if (verVal === 20) pdfDoc.setVersion("2.0");
      }
      bytes = pdfDoc.save();
    } catch {
      // Ignore invalid JSON FilterData per LibreOffice fallback profile
    }
  }
  return bytes;
}
