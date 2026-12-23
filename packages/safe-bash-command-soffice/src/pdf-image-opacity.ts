import {cosDict, cosName, cosNumber, dictGet, dictSet, type PdfPage} from "@poe-code/pdf-ast";

export function pictureOpacity(page: PdfPage, opacity: number | undefined): void {
  if (opacity === undefined || opacity === 1) return;
  const resources = page.getResourcesDict();
  const states = page.cosDoc.resolveDict(dictGet(resources, "ExtGState")) ?? cosDict({});
  const name = `PictureAlpha${Math.round(opacity * 100)}`;
  dictSet(states, name, cosDict({ca: cosNumber(opacity)}));
  dictSet(resources, "ExtGState", states);
  const nodes = page.getContentAst(), image = nodes.pop()!;
  nodes.push({kind: "graphics-group", ops: [
    {kind: "state-op", operator: "gs", operands: [cosName(name)]}, image
  ]});
  page.setContentAst(nodes);
}
