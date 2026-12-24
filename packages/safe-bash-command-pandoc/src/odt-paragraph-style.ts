import {encodeXML} from "entities";
import {readNumericUnit} from "./numeric-unit.js";
import type {AdapterContext} from "./types.js";

/** Resolved solid paragraph edges from the HTML paragraph/Div handoff.
 * Keep each declaration bounded even when the retained AST streams a large attribute. */
export async function odtParagraphStyle(source: Iterable<string> | AsyncIterable<string>, context: AdapterContext, parent: string): Promise<{name: string; properties: string; parent: string} | undefined> {
  let declaration = "", oversized = false, quote = "", escaped = false, depth = 0;
  const borders: Partial<Record<"bottom" | "top" | "left" | "right", string>> = {}, padding = {bottom: 1.4, top: 1.4, left: 1.4, right: 1.4};
  const finish = async () => {
    const colon = declaration.indexOf(":");
    if (!oversized && colon >= 0) {
      const property = declaration.slice(0, colon).trim().toLowerCase(), value = declaration.slice(colon + 1).trim().toLowerCase();
      const side = property.slice(property.lastIndexOf("-") + 1);
      if (side !== "bottom" && side !== "top" && side !== "left" && side !== "right") {declaration = ""; return;}
      if (property === `border-${side}`) {
        if (value === "none") borders[side] = "none";
        else {
          const tokens = value.split("\t").join(" ").split("\n").join(" ").split("\r").join(" ").split("\f").join(" ").split(" ").filter(Boolean);
          if (tokens.length === 3 && tokens[1] === "solid" && tokens[2]!.length === 7 && tokens[2]![0] === "#" && [...tokens[2]!.slice(1)].every(char => "0123456789abcdef".includes(char))) {
            const width = await readNumericUnit([tokens[0]!]);
            if (width.unit === "pt" && Number.isFinite(width.value) && width.value >= 0) borders[side] = width.value ? `${width.value}pt solid ${tokens[2]}` : "none";
          }
        }
      } else if (property === `padding-${side}`) {
        const length = await readNumericUnit([value]);
        if (length.unit === "pt" && Number.isFinite(length.value) && length.value >= 0) padding[side] = length.value;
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
  const names: string[] = [], properties: string[] = [];
  for (const side of ["bottom", "top", "left", "right"] as const) {
    const border = borders[side];
    if (border === undefined) continue;
    if (border === "none") padding[side] = 0;
    names.push(`${side[0]!.toUpperCase()}${side.slice(1)}Border${border.split(" ").join("_").split("#").join("")}Padding${padding[side]}`);
    properties.push(`fo:border-${side}="${border}" fo:padding-${side}="${padding[side]}pt"`);
  }
  if (!names.length) return undefined;
  return {name: `${names.join("_")}_${parent}`.split("+").join("_"), parent, properties: properties.join(" ")};
}

export function odtParagraphStyleXml(style: {name: string; properties: string; parent: string}, context: AdapterContext): string {
  const xml = `<style:style style:name="${encodeXML(style.name)}" style:family="paragraph"${style.parent ? ` style:parent-style-name="${encodeXML(style.parent)}"` : ""}><style:paragraph-properties ${style.properties}/></style:style>`;
  context.charge("references", 1);
  context.charge("retainedBytes", xml.length * 2);
  return xml;
}
