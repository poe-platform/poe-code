import { dictGet, type PdfCosDict, type PdfCosNode } from "../ast.js";
import { PdfError } from "../errors.js";

/** A page-owned widget cannot be refreshed through a parent with no Kids. */
export function* validateFormWidgetLinksSteps(page: PdfCosDict): Generator<PdfCosNode | undefined, void, PdfCosNode | undefined> {
  const annots = yield dictGet(page, "Annots");
  if (annots?.kind !== "array") return;
  for (const node of annots.items) {
    const widget = yield node;
    if (widget?.kind !== "dict") continue;
    const subtype = yield dictGet(widget, "Subtype");
    if (subtype?.kind !== "name" || subtype.decoded !== "Widget") continue;
    const parent = yield dictGet(widget, "Parent");
    if (parent?.kind !== "dict") continue;
    const kids = yield dictGet(parent, "Kids");
    if (!kids || (kids.kind === "array" && !kids.items.length)) {
      throw new PdfError("E_CAPABILITY", "invalid PDF form: widget parent has no child widgets");
    }
  }
}
