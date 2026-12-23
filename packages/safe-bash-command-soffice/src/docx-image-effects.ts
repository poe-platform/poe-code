import type {OfficeElement, OfficeXml} from "./retained-office-xml.js";
import type {RetainedImage} from "./retained-blocks.js";

// DrawingML flat-cap preset lengths, second-dot counts and gaps, in line-width percent.
// Recorded from LibreOffice's named ODF dash definitions.
export const docxPictureDashes = {
  dash: [400, 0, 300], dot: [100, 0, 300], lgDash: [800, 0, 300],
  dashDot: [400, 1, 300], lgDashDot: [800, 1, 300], lgDashDotDot: [800, 2, 300],
  sysDot: [100, 0, 100], sysDash: [300, 0, 100],
  sysDashDot: [300, 1, 100], sysDashDotDot: [300, 2, 100]
} as const;

/** Rotation retains glow on Draw shapes; glow alone never changes Writer identity. */
export async function docxImageEffects(xml: OfficeXml, drawing: OfficeElement, rotation: number): Promise<Pick<RetainedImage, "shadow" | "softEdgeRadius" | "glow" | "border" | "stroke" | "opacity">> {
  const result: {shadow?: RetainedImage["shadow"]; softEdgeRadius?: number; glow?: RetainedImage["glow"]; border?: RetainedImage["border"]; stroke?: RetainedImage["stroke"]; opacity?: number} = {};
  const attribute = async (element: OfficeElement, name: string) => {
    const range = await xml.attribute(element, name);
    if (!range) return undefined;
    if (range.length > 64) throw new Error(`Invalid DOCX picture ${name === "amt" ? "opacity" : name === "rad" ? "effect" : "shadow"} attribute`);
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
      throw new Error(`Invalid DOCX picture ${name === "amt" ? "opacity" : name === "rad" ? "effect" : "shadow"} geometry`);
    return value;
  };
  // Rotated inline pictures retain Draw transparency. Plain Writer graphics
  // discard alphaModFix; the other DrawingML alpha effects are ignored too.
  if (rotation) for await (const blip of xml.elements(drawing.open + 1, drawing.end, ["blip"]))
    for await (const alpha of xml.elements(blip.open + 1, blip.end, ["alphaModFix"], true)) {
      const amount = await integer(alpha, "amt", 100000);
      if (amount < 0 || amount > 100000) throw new Error("Invalid DOCX picture opacity");
      result.opacity = Math.trunc(amount / 1000) / 100;
    }
  for await (const properties of xml.elements(drawing.open + 1, drawing.end, ["spPr"], true))
    for await (const effects of xml.elements(properties.open + 1, properties.end, ["effectLst"]))
      for await (const shadow of xml.elements(effects.open + 1, effects.end, rotation ? ["glow"] : ["outerShdw", "softEdge"], true)) {
        if (await xml.name(shadow.name) === "softEdge") {
          const radius = await integer(shadow, "rad", 0);
          if (radius < 0 || radius > 27273042316900) throw new Error("Invalid DOCX picture soft edge radius");
          // DrawingML convertEmuToHmm rounds directly to hundredths of a millimeter.
          result.softEdgeRadius = Math.round(radius / 360) / 100;
          continue;
        }
        const glow = await xml.name(shadow.name) === "glow";
        if (glow ? result.glow : result.shadow) continue;
        // Transformed shadows have separate retention requirements.
        if (!glow && (await integer(shadow, "sx", 100000) !== 100000 ||
            await integer(shadow, "sy", 100000) !== 100000 || await integer(shadow, "kx", 0) !== 0 || await integer(shadow, "ky", 0) !== 0)) continue;
        const distance = glow ? 0 : await integer(shadow, "dist", 0), direction = glow ? 0 : await integer(shadow, "dir", 0), blur = await integer(shadow, glow ? "rad" : "blurRad", 0);
        if (blur < 0 || blur > 27273042316900 || distance < 0 || distance > 27273042316900 || direction < 0 || direction >= 21600000)
          throw new Error(`Invalid DOCX picture ${glow ? "glow" : "shadow"} geometry`);
        for await (const color of xml.elements(shadow.open + 1, shadow.end, ["srgbClr"], true)) {
          const rgb = await attribute(color, "val");
          if (rgb?.length !== 6 || [...rgb.toLowerCase()].some(c => !"0123456789abcdef".includes(c)))
            throw new Error(`Invalid DOCX picture ${glow ? "glow" : "shadow"} color`);
          let opacity = 100;
          for await (const alpha of xml.elements(color.open + 1, color.end, ["alpha"], true)) {
            const value = await integer(alpha, "val", 100000);
            if (value < 0 || value > 100000) throw new Error(`Invalid DOCX picture ${glow ? "glow" : "shadow"} opacity`);
            opacity = value / 1000;
          }
          if (glow) {
            result.glow = {radius: Math.round(blur / 360) / 100, color: Number.parseInt(rgb, 16), transparency: 100 - opacity};
            break;
          }
          // Writer truncates EMU -> mm100 and each projected offset, then rounds
          // both offsets and blur through internal twips before exporting mm100.
          const angle = direction * Math.PI / 10800000, mm100 = Math.trunc(distance / 360);
          const offset = (projection: number) => Math.round(Math.round(Math.trunc(mm100 * projection) * 72 / 127) * 127 / 72) / 100;
          result.shadow = {x: offset(Math.cos(angle)), y: offset(Math.sin(angle)), color: Number.parseInt(rgb, 16), opacity, blur: Math.round(Math.round(Math.trunc(blur / 360) * 72 / 127) * 127 / 72) / 100};
          break;
        }
      }
  // Unrotated Writer graphics use BorderLine2, which drops dash and alpha.
  // Unrotated shadow and soft-edge pictures have separate stroke requirements.
  if (rotation || !result.shadow && result.softEdgeRadius === undefined) {
    for await (const properties of xml.elements(drawing.open + 1, drawing.end, ["spPr"], true))
      for await (const line of xml.elements(properties.open + 1, properties.end, ["ln"], true)) {
        const width = await integer(line, "w", 0);
        if (width < 0 || width > 20116800) throw new Error("Invalid DOCX picture border width");
        if (!rotation && !width) continue;
        let preset: keyof typeof docxPictureDashes | undefined;
        if (rotation) {
          let supported = true;
          for await (const dash of xml.elements(line.open + 1, line.end, ["prstDash", "custDash"], true)) {
            const value = await attribute(dash, "val");
            if (await xml.name(dash.name) === "custDash") supported = false;
            else if (value && Object.hasOwn(docxPictureDashes, value)) preset = value as keyof typeof docxPictureDashes;
            else if (value !== "solid") supported = false;
          }
          if (!supported) continue;
        }
        for await (const fill of xml.elements(line.open + 1, line.end, ["noFill", "solidFill"], true)) {
          if (await xml.name(fill.name) === "noFill") break;
          for await (const color of xml.elements(fill.open + 1, fill.end, ["srgbClr"], true)) {
            const rgb = await attribute(color, "val");
            if (rgb?.length !== 6 || [...rgb.toLowerCase()].some(c => !"0123456789abcdef".includes(c)))
              throw new Error("Invalid DOCX picture border color");
            // LineWidth rounds EMU into integer hundredths of a millimeter.
            if (rotation) {
              let opacity = 100;
              for await (const alpha of xml.elements(color.open + 1, color.end, ["alpha"], true)) {
                const value = await integer(alpha, "val", 100000);
                if (value < 0 || value > 100000) throw new Error("Invalid DOCX picture stroke opacity");
                opacity = value / 1000;
              }
              // Zero width is a Draw hairline; even zero opacity retains the stroke.
              result.stroke = {width: Math.round(width / 360) / 100, color: Number.parseInt(rgb, 16), opacity, preset};
            } else result.border = {width: Math.round(width / 360) * 72 / 2540, color: Number.parseInt(rgb, 16)};
            break;
          }
          break;
        }
      }
  }
  return result;
}
