import type { CellValue, Workbook } from "@poe-code/spreadsheet-ast";

/** C-locale text entry, independent of JavaScript's permissive Date.parse. */
export function inferText(text: string, book: Workbook, format?: string): { value: CellValue; format?: string } {
  if (!text) return { value: { kind: "blank" } };
  if (text.startsWith("'")) return { value: { kind: "string", value: text.slice(1) } };
  if (format === "@") return { value: { kind: "string", value: text } };
  if (["#NULL!", "#DIV/0!", "#VALUE!", "#REF!", "#NAME?", "#NUM!", "#N/A"].includes(text))
    return { value: { kind: "error", value: text } };
  const trimmed = text.trim();
  if (text.toUpperCase() === "TRUE" || text.toUpperCase() === "FALSE")
    return { value: { kind: "boolean", value: text.toUpperCase() === "TRUE" } };
  let separator = trimmed.includes("T") ? trimmed.indexOf("T") : trimmed.indexOf(" ");
  const dateText = separator < 0 ? trimmed : trimmed.slice(0, separator);
  const slashDate = dateText.includes("/");
  let dateParts = dateText.split(slashDate ? "/" : "-");
  let dateFormat = slashDate ? "m/d/yyyy" : "yyyy-mm-dd";
  if (slashDate && dateParts.length === 3) dateParts.unshift(dateParts.pop()!);
  if (separator < 0 && dateParts.length === 2) {
    if (dateParts[0]!.length === 4) {
      dateParts.push("1"); dateFormat = "yyyy/m";
    } else if (dateParts[1]!.length === 4) {
      dateParts = [dateParts[1]!, dateParts[0]!, "1"]; dateFormat = "m/yyyy";
    }
  }
  const words = trimmed.split(",").join("").split(trimmed.includes(" ") ? " " : "-").filter(Boolean);
  if (words.length === 3) {
    const months = ["january", "february", "march", "april", "may", "june", "july", "august", "september", "october", "november", "december"];
    for (const index of [0, 1]) {
      const month = months.findIndex(name => name === words[index]!.toLowerCase() || name.slice(0, 3) === words[index]!.toLowerCase());
      if (month < 0) continue;
      dateParts = [words[2]!, String(month + 1), words[1 - index]!];
      dateFormat = index === 0 ? "mmm/dd/yyyy" : "d-mmm-yyyy";
      separator = -1;
      break;
    }
  }
  if (dateParts.length === 3 && dateParts[0]!.length === 4 &&
    dateParts.every(part => part.length > 0 && [...part].every(c => c >= "0" && c <= "9"))) {
    const [year, month, day] = dateParts.map(Number) as [number, number, number];
    const date = new Date(0); date.setUTCFullYear(year, month - 1, day); date.setUTCHours(0, 0, 0, 0);
    if (year >= 1900 && date.getUTCFullYear() === year && date.getUTCMonth() === month - 1 && date.getUTCDate() === day) {
      let value = (date.getTime() - Date.UTC(book.dateSystem === "1904" ? 1904 : 1899, book.dateSystem === "1904" ? 0 : 11, book.dateSystem === "1904" ? 1 : 31)) / 86400000;
      if (book.dateSystem !== "1904" && month > 2 || book.dateSystem !== "1904" && year > 1900) value++;
      if (separator < 0) return { value: { kind: "number", value }, format: dateFormat };
      const iso = trimmed[separator] === "T", utc = iso && trimmed.endsWith("Z");
      let time = trimmed.slice(separator + 1, utc ? -1 : undefined).trim();
      const meridiem = time.slice(-3).toUpperCase();
      const ampm = !iso && (meridiem === " AM" || meridiem === " PM");
      if (ampm) time = time.slice(0, -3);
      const parts = time.split(":");
      if ((parts.length === 2 || parts.length === 3) && parts.every((part, index) => {
        const digits = index === 2 ? part.split(".") : [part];
        return digits.length <= 2 && digits.every(group => group.length > 0 && [...group].every(c => c >= "0" && c <= "9"));
      })) {
        let hour = Number(parts[0]);
        const minute = Number(parts[1]), second = Number(parts[2] ?? 0);
        if (hour >= (ampm ? 1 : 0) && hour < (ampm ? 13 : 24) && minute < 60 && second < 60) {
          if (ampm) hour = hour % 12 + (meridiem === " PM" ? 12 : 0);
          value += (hour * 3600 + minute * 60 + second) / 86400;
          return { value: { kind: "number", value }, format: iso ? 'yyyy-mm-dd"T"hh:mm:ss' + (utc ? '"Z"' : "") :
            (slashDate ? "m/d/yyyy" : "yyyy-mmm-dd") + " h:mm:ss" + (ampm ? " AM/PM" : "") };
        }
      }
    }
  }
  const meridiem = trimmed.slice(-2).toUpperCase();
  if (meridiem === "AM" || meridiem === "PM") {
    const parts = trimmed.slice(0, -2).trimEnd().split(":");
    const valid = parts.length <= 3 && parts.every((part, index) => part.length > 0 &&
      [...part].every(c => c >= "0" && c <= "9" || index === 2 && c === "."));
    const [hour = 0, minute = 0, second = 0] = parts.map(Number);
    if (valid && hour >= 1 && hour <= 12 && minute < 60 && second >= 0 && second < 60) {
      const hours = hour % 12 + (meridiem === "PM" ? 12 : 0);
      return { value: { kind: "number", value: (hours * 3600 + minute * 60 + second) / 86400 }, format: "h:mm:ss AM/PM" };
    }
  }
  let numeric = trimmed, percent = false;
  if (numeric.startsWith("−")) numeric = "-" + numeric.slice(1);
  const currency = numeric.startsWith("$");
  if (currency) numeric = numeric.slice(1);
  else if (numeric.startsWith("-$") || numeric.startsWith("+$")) numeric = numeric[0] + numeric.slice(2).trim();
  if (numeric.endsWith("%")) { percent = true; numeric = numeric.slice(0, -1).trim(); }
  if (numeric.includes(",")) {
    const sign = numeric.startsWith("+") || numeric.startsWith("-") ? numeric[0]! : "";
    const unsigned = numeric.slice(sign.length);
    let end = 0;
    while (end < unsigned.length && (unsigned[end]! >= "0" && unsigned[end]! <= "9" || unsigned[end] === ",")) end++;
    const groups = unsigned.slice(0, end).split(",");
    if (groups[0]!.length > 0 && groups[0]!.length <= 3 && groups.slice(1).every(group => group.length === 3))
      numeric = sign + groups.join("") + unsigned.slice(end);
  }
  let offset = numeric[0] === "+" || numeric[0] === "-" ? 1 : 0, digits = 0;
  while (numeric[offset]! >= "0" && numeric[offset]! <= "9") { offset++; digits++; }
  if (numeric[offset] === ".") {
    offset++; while (numeric[offset]! >= "0" && numeric[offset]! <= "9") { offset++; digits++; }
  }
  if (digits && numeric[offset]?.toLowerCase() === "e") {
    offset++; if (numeric[offset] === "+" || numeric[offset] === "-") offset++;
    const start = offset; while (numeric[offset]! >= "0" && numeric[offset]! <= "9") offset++;
    if (start === offset) digits = 0;
  }
  if (digits && offset === numeric.length && Number.isFinite(Number(numeric)))
    return { value: { kind: "number", value: Number(numeric) / (percent ? 100 : 1) },
      ...(currency ? { format: Number.isInteger(Number(numeric)) ? "$#,##0_);[Red]($#,##0)" : "$#,##0.00_);[Red]($#,##0.00)" } : percent ? { format: "0%" } : {}) };
  return { value: { kind: "string", value: text } };
}
