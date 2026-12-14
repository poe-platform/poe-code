import type {OfficeElement, OfficeXml} from "./retained-office-xml.js";
import type {RetainedImage} from "./retained-blocks.js";

/** DrawingML effects retained on editable inline pictures; glow stays a Writer graphic. */
export async function docxImageEffects(xml: OfficeXml, drawing: OfficeElement): Promise<{shadow?: RetainedImage["shadow"]; softEdgeRadius?: number}> {
  const result: {shadow?: RetainedImage["shadow"]; softEdgeRadius?: number} = {};
  const attribute = async (element: OfficeElement, name: string) => {
    const range = await xml.attribute(element, name);
    if (!range) return undefined;
    if (range.length > 64) throw new Error(`Invalid DOCX picture ${name === "rad" ? "soft edge" : "shadow"} attribute`);
    let value = "";
    for await (const bytes of xml.xml.value(range, true)) value += new TextDecoder().decode(bytes);
    return value.trim();
  };
  const integer = async (element: OfficeElement, name: string, fallback: number) => {
    const text = await attribute(element, name);
    if (text === undefined) return fallback;
    const digits = text.startsWith("-") || text.startsWith("+") ? text.slice(1) : text;
    const value = Number(text);
    if (!digits || [...digits].some(c => c < "0" || c > "9") || !Number.isSafeInteger(value))
      throw new Error(`Invalid DOCX picture ${name === "rad" ? "soft edge" : "shadow"} geometry`);
    return value;
  };
  for await (const properties of xml.elements(drawing.open + 1, drawing.end, ["spPr"], true))
    for await (const effects of xml.elements(properties.open + 1, properties.end, ["effectLst"]))
      for await (const shadow of xml.elements(effects.open + 1, effects.end, ["outerShdw", "softEdge"], true)) {
        if (await xml.name(shadow.name) === "softEdge") {
          const radius = await integer(shadow, "rad", 0);
          if (radius < 0 || radius > 27273042316900) throw new Error("Invalid DOCX picture soft edge radius");
          // DrawingML convertEmuToHmm rounds directly to hundredths of a millimeter.
          result.softEdgeRadius = Math.round(radius / 360) / 100;
          continue;
        }
        if (result.shadow) continue;
        // Transformed shadows have separate retention requirements.
        if (await integer(shadow, "sx", 100000) !== 100000 ||
            await integer(shadow, "sy", 100000) !== 100000 || await integer(shadow, "kx", 0) !== 0 || await integer(shadow, "ky", 0) !== 0) continue;
        const distance = await integer(shadow, "dist", 0), direction = await integer(shadow, "dir", 0), blur = await integer(shadow, "blurRad", 0);
        if (blur < 0 || blur > 27273042316900 || distance < 0 || distance > 27273042316900 || direction < 0 || direction >= 21600000)
          throw new Error("Invalid DOCX picture shadow geometry");
        for await (const color of xml.elements(shadow.open + 1, shadow.end, ["srgbClr"], true)) {
          const rgb = await attribute(color, "val");
          if (rgb?.length !== 6 || [...rgb.toLowerCase()].some(c => !"0123456789abcdef".includes(c)))
            throw new Error("Invalid DOCX picture shadow color");
          let opacity = 100;
          for await (const alpha of xml.elements(color.open + 1, color.end, ["alpha"], true)) {
            const value = await integer(alpha, "val", 100000);
            if (value < 0 || value > 100000) throw new Error("Invalid DOCX picture shadow opacity");
            opacity = value / 1000;
          }
          // Writer truncates EMU -> mm100 and each projected offset, then rounds
          // both offsets and blur through internal twips before exporting mm100.
          const angle = direction * Math.PI / 10800000, mm100 = Math.trunc(distance / 360);
          const offset = (projection: number) => Math.round(Math.round(Math.trunc(mm100 * projection) * 72 / 127) * 127 / 72) / 100;
          result.shadow = {x: offset(Math.cos(angle)), y: offset(Math.sin(angle)), color: Number.parseInt(rgb, 16), opacity, blur: Math.round(Math.round(Math.trunc(blur / 360) * 72 / 127) * 127 / 72) / 100};
          break;
        }
      }
  return result;
}
