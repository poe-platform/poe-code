import {encodeXML} from "entities";
import {readNumericUnit} from "./numeric-unit.js";
import type {AdapterContext} from "./types.js";

/** Read resolved point sizes, RGB colors, font families and HTML escapement without collecting an arbitrarily large style attribute.
 * Other declarations keep their existing unsupported/ignored behavior. */
export async function odtSpanStyle(source: Iterable<string> | AsyncIterable<string>, context: AdapterContext): Promise<{name: string; properties: string; script?: "Superscript" | "Subscript"; font?: {name: string; family: string}} | undefined> {
  let declaration = "", oversized = false, quote = "", escaped = false, depth = 0, size: number | undefined, color: string | undefined, background: string | undefined, family: string | undefined, position: string | undefined;
  const finish = async () => {
    const colon = declaration.indexOf(":");
    if (!oversized && colon >= 0) {
      const property = declaration.slice(0, colon).trim().toLowerCase(), value = declaration.slice(colon + 1).trim();
      if (property === "font-size") {
        const length = await readNumericUnit([value]);
        if (length.unit === "pt" && Number.isFinite(length.value) && length.value > 0) size = length.value;
      } else if (property === "-soffice-text-position" && (value === "33% 80%" || value === "-8% 80%")) {
        // Resolved HTML-origin escapement. Generic semantic scripts retain their defaults.
        position = value;
      } else if ((property === "color" || property === "background-color") && value.length === 7 && value[0] === "#" && [...value.slice(1)].every(char => "0123456789abcdefABCDEF".includes(char))) {
        if (property === "color") color = value.toLowerCase();
        else background = value.toLowerCase();
      } else if (property === "background-color" && value.toLowerCase() === "transparent") background = "transparent";
      else if (property === "font-family") {
        const quoted = value[0] === '"' || value[0] === "'";
        const font = quoted && value.at(-1) === value[0] ? value.slice(1, -1) : value;
        // The producer supplies a resolved family, not a CSS fallback list or expression.
        if (font.trim() && [...font].every(char => char.codePointAt(0)! >= 32 && !['"', "'", "\\", ",", ";", "(", ")", "<", ">"].includes(char) && char !== "\ufffe" && char !== "\uffff")
          && (quoted || !["inherit", "initial", "unset", "revert"].includes(font.toLowerCase()))) family = font.trim();
      }
    }
    declaration = ""; oversized = false;
  };
  for await (const chunk of source) {
    await context.cooperate(chunk.length);
    for (const char of chunk) {
      if (char === ";" && !quote && !depth && !escaped) {await finish(); continue;}
      if (escaped) escaped = false;
      else if (char === "\\") escaped = true;
      else if (quote) {if (char === quote) quote = "";}
      else if (char === '"' || char === "'") quote = char;
      else if (char === "(") depth++;
      else if (char === ")" && depth) depth--;
      if (declaration.length < 4096) declaration += char;
      else oversized = true;
    }
  }
  if (!quote && !depth && !escaped) await finish();
  if (size === undefined && color === undefined && background === undefined && family === undefined && position === undefined) return undefined;
  const font = family === undefined ? undefined : {name: "Font" + [...family].map(char => char.codePointAt(0)!.toString(16)).join("_"), family};
  const name = (size === undefined ? "" : `FontSize${size}`.split("+").join("_")) + (color === undefined ? "" : `Color${color.slice(1)}`) + (background === undefined ? "" : `Background${background === "transparent" ? background : background.slice(1)}`) + (font?.name ?? "") + (position === undefined ? "" : position === "33% 80%" ? "HtmlSuper" : "HtmlSub");
  const properties = [size === undefined ? "" : `fo:font-size="${size}pt"`, color === undefined ? "" : `fo:color="${color}"`, background === undefined ? "" : `fo:background-color="${background}"`, font ? `style:font-name="${font.name}"` : "", position === undefined ? "" : `style:text-position="${position}"`].filter(Boolean).join(" ");
  return {name, properties, ...(font ? {font} : {}), ...(position ? {script: position === "33% 80%" ? "Superscript" as const : "Subscript" as const} : {})};
}

export function odtSpanStyleXml(style: {name: string; properties: string}, context: AdapterContext): string {
  const xml = `<style:style style:name="${style.name}" style:family="text"><style:text-properties ${style.properties}/></style:style>`;
  context.charge("references", 1);
  context.charge("retainedBytes", xml.length * 2);
  return xml;
}

export function odtFontFaceXml(font: {name: string; family: string}, context: AdapterContext): string {
  const xml = `<style:font-face style:name="${font.name}" svg:font-family="${encodeXML(font.family)}"/>`;
  context.charge("references", 1);
  context.charge("retainedBytes", xml.length * 2);
  return xml;
}
