import type {OfficeElement, OfficeXml} from "./retained-office-xml.js";

/** Include text-box paragraphs without keeping a document-sized traversal stack. */
export async function* docxParagraphs(xml: OfficeXml): AsyncGenerator<OfficeElement> {
  for await (const opening of xml.elements(0, xml.count, ["p"], true, true)) {
    for await (const paragraph of xml.elements(opening.first, xml.count, ["p"], true)) {
      yield paragraph;
      break;
    }
  }
}

/** Properties inside a nested text box belong to that box's paragraphs. */
export async function* docxParagraphProperties(xml: OfficeXml, parent: OfficeElement): AsyncGenerator<OfficeElement> {
  for await (const element of xml.elements(parent.open + 1, parent.end, ["pPr", "txbxContent"], true))
    if (await xml.name(element.name) === "pPr") yield element;
}
