import {isUnicodeAlpha} from "@poe-code/spreadsheet-engine/workbook/unicode-sheet-name";
import type {OfficeElement, OfficeXml} from "./retained-office-xml.js";

/** Qualify ordinary same-column ranges without retaining table contents. */
export async function docxTableAbove(xml: OfficeXml, table: OfficeElement, target: OfficeElement, column: number): Promise<{range: string; result: string} | undefined> {
  let candidate = false;
  for await (const ignoredField of xml.elements(target.open + 1, target.end, ["fldSimple", "instrText"], true)) { candidate = true; break; }
  if (!candidate || column >= 63) return;
  let rows = 0, width: number | undefined, first = 1, last = 0, sum = 0;
  for await (const row of xml.elements(table.open + 1, table.end, ["tr"])) {
    // The lexical reader checks cancellation and yields during every traversal.
    if (++rows > 1024) return;
    let cells = 0, found = false, numeric: number | undefined;
    for await (const cell of xml.elements(row.open + 1, row.end, ["tc"])) {
      if (++cells > 63) return;
      // Merged, nested and offset grids need different cell addresses.
      for await (const ignoredProperty of xml.elements(cell.open + 1, cell.end, ["gridSpan", "hMerge", "vMerge", "tbl"], true)) return;
      if (cell.first === target.first) found = true;
      if (cells - 1 !== column || found) continue;
      let value = "", paragraphs = 0, ordinary = true;
      for await (const paragraph of xml.elements(cell.open + 1, cell.end, ["p"])) {
        if (++paragraphs > 1) { ordinary = false; break; }
        for await (const part of xml.elements(paragraph.open + 1, paragraph.end, ["t", "fldSimple", "fldChar", "instrText", "tab", "br", "cr", "drawing", "pict", "sym", "oMath"], true)) {
          if (await xml.name(part.name) !== "t" || part.body.length + value.length > 256) { ordinary = false; break; }
          // Bound the complete value even when its digits span several runs.
          for await (const bytes of xml.xml.value(part.body, false)) value += new TextDecoder().decode(bytes);
        }
        if (!ordinary) break;
      }
      value = value.trim();
      if (!ordinary) return;
      // Leading-letter labels are nonvalues even when later text contains digits.
      const initial = value.codePointAt(0);
      if (initial !== undefined && isUnicodeAlpha(initial)) continue;
      // Writer accepts the integer prefix for range classification, but the
      // complete word label contributes zero to numeric evaluation.
      const words = value.split(" "), prefix = words[0]!;
      const integer = prefix.startsWith("+") || prefix.startsWith("-") ? prefix.slice(1) : prefix;
      if (words.length === 2 && integer && [...integer].every(char => char >= "0" && char <= "9") &&
        Math.abs(Number(prefix)) <= Number.MAX_SAFE_INTEGER && words[1] &&
        [...words[1]].every(char => char >= "A" && char <= "Z" || char >= "a" && char <= "z")) {
        numeric = 0;
        continue;
      }
      const percentage = value.endsWith("%"), digits = percentage ? value.slice(0, -1).trimEnd() : value;
      const parsed = Number(digits);
      if (digits && [...digits].every(char => "0123456789+-.".includes(char)) && Math.abs(parsed) <= Number.MAX_SAFE_INTEGER) numeric = parsed / (percentage ? 100 : 1);
      else if (!percentage && digits.includes(",")) {
        const unsigned = digits.startsWith("+") || digits.startsWith("-") ? digits.slice(1) : digits;
        const parts = unsigned.split("."), groups = parts[0]!.split(",");
        if (parts.length > 2 || groups.some(group => !group || [...group].some(char => char < "0" || char > "9")) ||
          parts[1] !== undefined && (!parts[1] || [...parts[1]].some(char => char < "0" || char > "9"))) return;
        const parsed = Number(digits.replaceAll(",", ""));
        if (Math.abs(parsed) > Number.MAX_SAFE_INTEGER) return;
        // Range classification accepts decimal commas, but Writer's English/default
        // numeric evaluation only contributes correctly grouped thousands.
        if (groups[0]!.length <= 3 && groups.slice(1).every(group => group.length === 3)) numeric = parsed;
        else if (parts.length === 1 && groups.length === 2) numeric = 0;
        else return;
      }
      // Do not mistake an unsupported numeric spelling for a text boundary.
      else if ([...value].some(char => char >= "0" && char <= "9")) return;
    }
    for await (const ignoredOffset of xml.elements(row.open + 1, row.end, ["gridBefore", "gridAfter"], true)) return;
    if (width !== undefined && width !== cells) return;
    width = cells;
    if (found) {
      if (rows === 1 || Math.abs(sum) > Number.MAX_SAFE_INTEGER) return;
      let letters = "", number = column + 1;
      while (number) { letters = String.fromCharCode(65 + (number - 1) % 26) + letters; number = Math.floor((number - 1) / 26); }
      // Writer's default numeric presentation rounds the total, not each input.
      const result = new Intl.NumberFormat("en-US", {useGrouping: false, maximumFractionDigits: 2}).format(sum);
      return {range: `<${letters}${rows - 1}:${letters}${first}>`, result: result === "-0" ? "0" : result};
    }
    // Outward search includes initial nonvalues, then the nearest numeric block.
    // Scanning top-down, replace that block only when a later one starts.
    if (numeric !== undefined) {
      if (last !== rows - 1) { first = rows; sum = 0; }
      last = rows;
      sum += numeric;
      if (Math.abs(sum) > Number.MAX_SAFE_INTEGER) return;
    }
  }
}
