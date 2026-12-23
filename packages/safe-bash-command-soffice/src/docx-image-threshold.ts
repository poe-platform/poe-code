import type {OfficeElement, OfficeXml} from "./retained-office-xml.js";

/** Keep the authored value, including zero, until PDF pixels are painted. */
export async function docxImageThreshold(xml: OfficeXml, drawing: OfficeElement): Promise<number | undefined> {
  for await (const blip of xml.elements(drawing.open + 1, drawing.end, ["blip"]))
    for await (const effect of xml.elements(blip.open + 1, blip.end, ["biLevel"], true)) {
      const range = await xml.attribute(effect, "thresh");
      if (!range) return 50000;
      if (range.length > 64) throw new Error("Invalid DOCX picture bilevel threshold");
      let text = "";
      for await (const bytes of xml.xml.value(range, true)) text += new TextDecoder().decode(bytes);
      text = text.trim();
      const digits = text.startsWith("+") ? text.slice(1) : text;
      const value = Number(text);
      if (!digits || [...digits].some(c => c < "0" || c > "9") || !Number.isInteger(value) || value < 0 || value > 100000)
        throw new Error("Invalid DOCX picture bilevel threshold");
      return value;
    }
  return undefined;
}
