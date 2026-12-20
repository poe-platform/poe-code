/** Writer preserves dotted capital I outside Turkish without changing word context. */
export function odtLowercase(value: string, turkishCase = false): string {
  if (turkishCase) return value.toLocaleLowerCase("tr");
  const lower = value.toLowerCase();
  let text = "", start = 0, expansion = 0;
  // U+0130 is the only default lowercase mapping that expands UTF-16 length.
  // Use source positions so authored i + combining dot is never composed.
  for (let at = value.indexOf("İ"); at !== -1; at = value.indexOf("İ", at + 1)) {
    const end = at + expansion++;
    text += lower.slice(start, end) + "İ";
    start = end + 2;
  }
  return text + lower.slice(start);
}
