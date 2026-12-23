import {readNumericUnit} from "./numeric-unit.js";
import type {AdapterContext} from "./types.js";

/** Read resolved point sizes and RGB colors without collecting an arbitrarily large style attribute.
 * Other declarations keep their existing unsupported/ignored behavior. */
export async function odtSpanStyle(source: Iterable<string> | AsyncIterable<string>, context: AdapterContext): Promise<{name: string; properties: string} | undefined> {
  let declaration = "", oversized = false, quote = "", escaped = false, depth = 0, size: number | undefined, color: string | undefined;
  const finish = async () => {
    const colon = declaration.indexOf(":");
    if (!oversized && colon >= 0) {
      const property = declaration.slice(0, colon).trim().toLowerCase(), value = declaration.slice(colon + 1).trim();
      if (property === "font-size") {
        const length = await readNumericUnit([value]);
        if (length.unit === "pt" && Number.isFinite(length.value) && length.value > 0) size = length.value;
      } else if (property === "color" && value.length === 7 && value[0] === "#" && [...value.slice(1)].every(char => "0123456789abcdefABCDEF".includes(char))) color = value.toLowerCase();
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
  if (size === undefined && color === undefined) return undefined;
  const name = (size === undefined ? "" : `FontSize${size}`.split("+").join("_")) + (color === undefined ? "" : `Color${color.slice(1)}`);
  const properties = [size === undefined ? "" : `fo:font-size="${size}pt"`, color === undefined ? "" : `fo:color="${color}"`].filter(Boolean).join(" ");
  return {name, properties};
}

export function odtSpanStyleXml(style: {name: string; properties: string}, context: AdapterContext): string {
  const xml = `<style:style style:name="${style.name}" style:family="text"><style:text-properties ${style.properties}/></style:style>`;
  context.charge("references", 1);
  context.charge("retainedBytes", xml.length * 2);
  return xml;
}
