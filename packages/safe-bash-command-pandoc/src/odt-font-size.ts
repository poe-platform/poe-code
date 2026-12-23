import {readNumericUnit} from "./numeric-unit.js";
import type {AdapterContext} from "./types.js";

/** Read resolved point sizes without collecting an arbitrarily large style attribute.
 * Other declarations keep their existing unsupported/ignored behavior. */
export async function odtFontSize(source: Iterable<string> | AsyncIterable<string>, context: AdapterContext): Promise<number | undefined> {
  let declaration = "", oversized = false, quote = "", escaped = false, depth = 0, size: number | undefined;
  const finish = async () => {
    const colon = declaration.indexOf(":");
    if (!oversized && colon >= 0 && declaration.slice(0, colon).trim().toLowerCase() === "font-size") {
      const {unit, value} = await readNumericUnit([declaration.slice(colon + 1).trim()]);
      if (unit === "pt" && Number.isFinite(value) && value > 0) size = value;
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
  return size;
}

export function odtFontSizeStyle(size: number, context: AdapterContext): {name: string; xml: string} {
  const name = `FontSize${size}`.split("+").join("_");
  const xml = `<style:style style:name="${name}" style:family="text"><style:text-properties fo:font-size="${size}pt"/></style:style>`;
  context.charge("references", 1);
  context.charge("retainedBytes", xml.length * 2);
  return {name, xml};
}
