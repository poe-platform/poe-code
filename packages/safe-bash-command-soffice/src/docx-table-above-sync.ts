import type {XmlElement} from "@poe-code/safe-fs/xml";

/** The buffered PDF route uses the same bounded ordinary table subset. */
export function docxTableAboveSync(table: XmlElement, target: XmlElement, column: number): {range: string; result: string} | undefined {
  function* elements(root: XmlElement): Generator<XmlElement> {
    const pending = [...root.children].reverse();
    while (pending.length) {
      const element = pending.pop()!;
      yield element;
      for (let index = element.children.length - 1; index >= 0; index--) pending.push(element.children[index]!);
    }
  }
  let candidate = false;
  for (const part of elements(target)) if (part.localName === "fldSimple" || part.localName === "instrText") { candidate = true; break; }
  if (!candidate || column >= 63) return;
  let rows = 0, width: number | undefined, first = 1, last = 0, sum = 0;
  for (const row of table.children) {
    if (row.localName !== "tr") continue;
    if (++rows > 1024) return;
    let cells = 0, found = false, numeric: number | undefined;
    for (const cell of row.children) {
      if (cell.localName !== "tc") continue;
      if (++cells > 63) return;
      for (const part of elements(cell)) if (["gridSpan", "hMerge", "vMerge", "tbl"].includes(part.localName)) return;
      if (cell === target) found = true;
      if (cells - 1 !== column || found) continue;
      let value = "", paragraphs = 0;
      for (const paragraph of cell.children) {
        if (paragraph.localName !== "p") continue;
        if (++paragraphs > 1) return;
        for (const part of elements(paragraph)) {
          if (["fldSimple", "fldChar", "instrText", "tab", "br", "cr", "drawing", "pict", "sym", "oMath"].includes(part.localName)) return;
          if (part.localName !== "t") continue;
          if (value.length + part.text.length > 256) return;
          value += part.text;
        }
      }
      value = value.trim();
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
      if (digits && [...digits].every(char => "0123456789+-".includes(char) || percentage && char === ".") && Math.abs(parsed) <= Number.MAX_SAFE_INTEGER) numeric = parsed / (percentage ? 100 : 1);
      else if ([...value].some(char => char >= "0" && char <= "9")) return;
    }
    for (const part of elements(row)) if (part.localName === "gridBefore" || part.localName === "gridAfter") return;
    if (width !== undefined && width !== cells) return;
    width = cells;
    if (found) {
      if (rows === 1 || Math.abs(sum) > Number.MAX_SAFE_INTEGER) return;
      let letters = "", number = column + 1;
      while (number) { letters = String.fromCharCode(65 + (number - 1) % 26) + letters; number = Math.floor((number - 1) / 26); }
      const result = new Intl.NumberFormat("en-US", {useGrouping: false, maximumFractionDigits: 2}).format(sum);
      return {range: `<${letters}${rows - 1}:${letters}${first}>`, result: result === "-0" ? "0" : result};
    }
    // Keep initial nonvalues and the nearest numeric block, as the retained reader does.
    if (numeric !== undefined) {
      if (last !== rows - 1) { first = rows; sum = 0; }
      last = rows;
      sum += numeric;
      if (Math.abs(sum) > Number.MAX_SAFE_INTEGER) return;
    }
  }
}
