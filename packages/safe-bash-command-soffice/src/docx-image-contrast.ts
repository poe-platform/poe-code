import type {OfficeElement, OfficeXml} from "./retained-office-xml.js";

export async function docxImageContrast(xml: OfficeXml, drawing: OfficeElement): Promise<number | undefined> {
  let contrast: number | undefined;
  for await (const blip of xml.elements(drawing.open + 1, drawing.end, ["blip"]))
    for await (const luminance of xml.elements(blip.open + 1, blip.end, ["lum"], true)) {
      const range = await xml.attribute(luminance, "contrast");
      if (!range) { contrast = undefined; continue; }
      if (range.length > 64) throw new Error("Invalid DOCX picture contrast");
      let text = "";
      for await (const bytes of xml.xml.value(range, true)) text += new TextDecoder().decode(bytes);
      text = text.trim();
      const digits = text.startsWith("-") || text.startsWith("+") ? text.slice(1) : text;
      const value = Number(text);
      if (!digits || [...digits].some(c => c < "0" || c > "9") || !Number.isInteger(value) || value < -100000 || value > 100000)
        throw new Error("Invalid DOCX picture contrast");
      contrast = value;
    }
  return contrast;
}
