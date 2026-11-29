/** Poppler's HTML creation date retains the PDF's UTC offset. */
export function htmlCreationDate(raw: string): string {
  const value = raw.startsWith("D:") ? raw.slice(2) : raw;
  const digits = (text: string) => text.length > 0 && [...text].every(char => char >= "0" && char <= "9");
  const year = value.slice(0, 4);
  if (year.length !== 4 || !digits(year)) return "";
  let offset = 4;
  const parts = ["01", "01", "00", "00", "00"];
  for (let i = 0; i < parts.length; i++) {
    const pair = value.slice(offset, offset + 2);
    if (pair.length !== 2 || !digits(pair)) break;
    parts[i] = pair; offset += 2;
  }
  let zone = "+00:00";
  const sign = value[offset];
  if (sign === "+" || sign === "-") {
    const hours = value.slice(offset + 1, offset + 3);
    offset += 3;
    if (value[offset] === "'") offset++;
    const minutes = value.slice(offset, offset + 2);
    zone = `${sign}${hours.length === 2 && digits(hours) ? hours : "00"}:${minutes.length === 2 && digits(minutes) ? minutes : "00"}`;
  }
  return `${year}-${parts[0]}-${parts[1]}T${parts[2]}:${parts[3]}:${parts[4]}${zone}`;
}
