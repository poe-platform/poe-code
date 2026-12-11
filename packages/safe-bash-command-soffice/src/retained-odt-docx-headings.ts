import type { OfficeElement, OfficeXml } from "./retained-office-xml.js";

/** Writer's implicit heading pool applies only when no paragraph style is supplied. */
export async function odtDocxHeading(content: OfficeXml, paragraph: OfficeElement) {
  if (await content.name(paragraph.name) !== "h" || await content.attribute(paragraph, "style-name")) return undefined;
  const range = await content.attribute(paragraph, "outline-level");
  let value = "";
  if (range && range.length <= 32) for await (const bytes of content.xml.value(range, true)) value += new TextDecoder().decode(bytes);
  const number = Number(value);
  const level = Number.isInteger(number) && number >= 1 ? Math.min(number, 10) : 1;
  // LibreOffice DocumentStylePoolManager: aHeadlineSizes and RES_POOLCOLL_HEADLINE1..10.
  return {
    size: [18, 16, 14, 13, 12, 12, 10, 10, 9, 9][level - 1]!,
    bold: true,
    italic: [4, 6, 8].includes(level),
    before: [12, 10, 7, 6, 6, 3, 3, 3, 3, 3][level - 1]!,
    after: level <= 4 ? 6 : 3
  };
}
