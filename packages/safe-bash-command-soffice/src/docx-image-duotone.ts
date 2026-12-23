import type {OfficeElement, OfficeXml} from "./retained-office-xml.js";

export async function docxImageDuotone(xml: OfficeXml, drawing: OfficeElement): Promise<readonly [number, number] | undefined> {
  for await (const blip of xml.elements(drawing.open + 1, drawing.end, ["blip"]))
    for await (const effect of xml.elements(blip.open + 1, blip.end, ["duotone"], true)) {
      const colors: number[] = [];
      for await (const color of xml.elements(effect.open + 1, effect.end, ["srgbClr"], true)) {
        const range = await xml.attribute(color, "val");
        if (!range || range.length !== 6 || colors.length === 2) throw new Error("Invalid DOCX picture duotone colors");
        let text = "";
        for await (const bytes of xml.xml.value(range, true)) text += new TextDecoder().decode(bytes);
        if (text.length !== 6 || [...text.toLowerCase()].some(c => !"0123456789abcdef".includes(c)))
          throw new Error("Invalid DOCX picture duotone colors");
        colors.push(Number.parseInt(text, 16));
      }
      if (colors.length !== 2) throw new Error("Unsupported DOCX picture duotone: expected two RGB colors");
      return [colors[0]!, colors[1]!];
    }
  return undefined;
}
