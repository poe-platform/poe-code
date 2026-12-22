import type {DocxRuby} from "./docx-ruby.js";

/** Only Writer's ordinary overstrike/up ruby subset; other equations keep their cache. */
export function rtfRubyInstruction(instruction: string): {annotation: string; base: string; alignment: DocxRuby["alignment"]; size: number} | undefined {
  if (instruction.length > 65536) return;
  const source = instruction.trim();
  let at = 0;
  const space = () => {while (at < source.length && source[at]!.trim() === "") at++;};
  const take = (value: string) => {if (!source.startsWith(value, at)) return false; at += value.length; return true;};
  const number = () => {
    const start = at;
    while (source[at] !== undefined && source[at]! >= "0" && source[at]! <= "9") at++;
    return at === start ? NaN : Number(source.slice(start, at));
  };
  if (!take("EQ") || source[at]?.trim() !== "") return;
  space();
  let alignment: DocxRuby["alignment"] = "center", size = 0;
  while (take("\\*")) {
    space();
    if (take("jc")) {
      const value = number();
      const selected = (["center", "distributeLetter", "distributeSpace", "left", "right"] as const)[value];
      if (!selected) return;
      alignment = selected;
    } else if (take("hps")) {
      const value = number();
      if (!Number.isSafeInteger(value) || value <= 0 || value > 1638) return;
      size = value / 2;
    } else if (take('"Font:')) {
      // LibreOffice ignores this switch: retain the enclosing run's font.
      const end = source.indexOf('"', at);
      if (end < 0) return;
      at = end + 1;
    } else return;
    space();
  }
  if (!size || !take("\\o")) return;
  if (source[at] === "\\" && !take("\\al") && !take("\\ar") && !take("\\ad")) return;
  if (!take("(\\s\\up")) return;
  space();
  if (!Number.isSafeInteger(number())) return;
  space();
  if (!take("(")) return;
  const start = at, end = source.indexOf("),", at);
  if (end < 0 || !source.endsWith(")")) return;
  const annotation = source.slice(start, end), base = source.slice(end + 2, -1);
  // Delimiters and further EQ operators require an equation grammar outside this subset.
  if (!annotation || !base) return;
  for (const text of [annotation, base]) for (const char of text) if ("(),\\\r\n\t".includes(char)) return;
  return {annotation, base, alignment, size};
}

/** Transition between the annotation and base runs of one editable DOCX ruby. */
export function docxRubyMarkup(previous: DocxRuby | undefined, next: DocxRuby | undefined): string {
  if (previous?.id === next?.id && previous?.annotation === next?.annotation) return "";
  let xml = previous ? previous.id === next?.id ? "</w:rt><w:rubyBase>" : `</w:${previous.annotation ? "rt" : "rubyBase"}></w:ruby></w:r>` : "";
  if (next && previous?.id !== next.id) {
    xml += `<w:r><w:ruby><w:rubyPr><w:rubyAlign w:val="${next.alignment}"/><w:hps w:val="${next.size! * 2}"/><w:hpsRaise w:val="${next.baseSize! * 2}"/><w:hpsBaseText w:val="${next.baseSize! * 2}"/></w:rubyPr><w:rt>`;
  }
  return xml;
}
