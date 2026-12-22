import {docxFieldWords} from "./docx-body-fields.js";
import type {OfficeXml} from "./retained-office-xml.js";

/** Retain supported index instructions without evaluating their saved entries. */
function sourceSettings(instruction: string):
  {kind: "contents"; level: number; marks: boolean} |
  {kind: "illustration"; category: string} |
  {kind: "bibliography"} |
  {kind: "alphabetical"; separators: boolean; runIn: boolean} | undefined {
  const words = docxFieldWords(instruction);
  const kind = words.shift()?.toUpperCase();
  if (kind === "BIBLIOGRAPHY") return words.length ? undefined : {kind: "bibliography"};
  if (kind === "INDEX") {
    let separators = false, runIn = false;
    for (let index = 0; index < words.length; index++) {
      const word = words[index];
      if (word === "\\r") runIn = true;
      else if (word === "\\h" || word === "\\e") {
        let value = words[++index];
        if (!value?.startsWith('"')) return;
        while (!value.endsWith('"') || value.length === 1) {
          if (++index >= words.length) return;
          value += " " + words[index];
        }
        if (value.slice(1, -1).includes('"')) return;
        if (word === "\\h") separators = true;
        // Writer normalizes the entry separator to its default tab template.
      } else return;
    }
    return {kind: "alphabetical", separators, runIn};
  }
  if (kind !== "TOC") return;
  let level = 10, marks = false, category: string | undefined, captionTemplate = false;
  for (let index = 0; index < words.length; index++) {
    const word = words[index];
    if (word === "\\f") marks = true;
    else if (word === "\\h") continue;
    else if (word === "\\n") captionTemplate = true;
    else if (word === "\\c" || word === "\\p") {
      let value = words[++index];
      if (!value?.startsWith('"')) return;
      while (!value.endsWith('"') || value.length === 1) {
        if (++index >= words.length) return;
        value += " " + words[index];
      }
      value = value.slice(1, -1);
      if (value.includes('"')) return;
      if (word === "\\c") {
        if (!value || category !== undefined) return;
        category = value;
      } else captionTemplate = true;
    }
    else if (word === "\\o") {
      const range = words[++index];
      if (!range?.startsWith('"1-') || !range.endsWith('"')) return;
      const end = range.slice(3, -1);
      if (!["1", "2", "3", "4", "5", "6", "7", "8", "9", "10"].includes(end)) return;
      level = Number(end);
    } else return;
  }
  if (category !== undefined) return {kind: "illustration", category};
  if (!captionTemplate) return {kind: "contents", level, marks};
}

/** Scan completed fields without collecting their cache or a document-sized map. */
export async function* docxIndexes(xml: OfficeXml) {
  const wrappers = xml.elements(0, xml.count, ["sdt"]);
  let wrapper = await wrappers.next(), title: number | undefined;
  let depth = 0, instruction = "", separated = false, first = 0, cache = 0, wrapperEnd = Infinity;
  let settings: ReturnType<typeof sourceSettings>;
  try {
    for await (const paragraph of xml.elements(0, xml.count, ["p", "tbl"], true)) {
      while (!wrapper.done && paragraph.first > wrapper.value.end) {
        wrapper = await wrappers.next(); title = undefined;
      }
      const inside = !wrapper.done && paragraph.first > wrapper.value.open && paragraph.end < wrapper.value.end;
      if (await xml.name(paragraph.name) === "tbl") {depth = 0; title = undefined; continue;}
      if (inside && title === undefined) title = paragraph.first;
      for await (const field of xml.elements(paragraph.open + 1, paragraph.end, ["fldChar", "instrText"], true)) {
        if (await xml.name(field.name) === "instrText") {
          if (depth === 1 && !separated) {
            for await (const chunk of xml.xml.value(field.body)) {
              instruction += new TextDecoder().decode(chunk).slice(0, 257 - instruction.length);
              if (instruction.length > 256) break;
            }
          }
          continue;
        }
        const range = await xml.attribute(field, "fldCharType");
        let type = "";
        if (range && range.length <= 16) for await (const chunk of xml.xml.value(range, true)) type += new TextDecoder().decode(chunk);
        if (type === "begin") {
          if (depth++ === 0) {
            instruction = ""; separated = false; settings = undefined;
            first = inside ? title ?? paragraph.first : paragraph.first;
            cache = paragraph.first;
            wrapperEnd = inside ? wrapper.value!.end : Infinity;
          } else if (!separated) instruction = " ".repeat(257);
        } else if (type === "separate" && depth === 1 && !separated) {
          separated = true; settings = sourceSettings(instruction);
          if (settings && settings.kind !== "contents") first = cache = paragraph.first;
        } else if (type === "end" && depth && --depth === 0) {
          if (settings && paragraph.end < wrapperEnd)
            yield {first, cache, end: paragraph.first, ...settings};
          // A later field in this SDT cannot claim an earlier index as its title.
          title = undefined;
        }
      }
    }
  } finally {await wrappers.return(undefined);}
}
