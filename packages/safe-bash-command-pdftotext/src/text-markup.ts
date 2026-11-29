export function escapeXml(text: string): string {
  return text
    .replaceAll("&", "&amp;")
    .replaceAll("'", "&apos;")
    .replaceAll("\"", "&quot;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;");
}
function* escaped(value: string): Generator<Uint8Array, void, void> {
  const encoder = new TextEncoder();
  for (let offset = 0; offset < value.length;) {
    let end = Math.min(value.length, offset + 4096);
    if (end < value.length && value.charCodeAt(end - 1) >= 0xd800 && value.charCodeAt(end - 1) <= 0xdbff) end--;
    yield encoder.encode(escapeXml(value.slice(offset, end))); offset = end;
  }
}
const infoNames = ["Subject", "Keywords", "Author", "Creator", "Producer"];
const dateNames = ["CreationDate", "ModDate"];

function pdfDate(raw: string): string {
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
  let zone = "Z";
  const sign = value[offset];
  if (sign === "+" || sign === "-") {
    const hourPair = value.slice(offset + 1, offset + 3);
    offset += 3;
    if (value[offset] === "'") offset++;
    const minutePair = value.slice(offset, offset + 2);
    const hours = hourPair.length === 2 && digits(hourPair) ? hourPair : "00";
    const minutes = minutePair.length === 2 && digits(minutePair) ? minutePair : "00";
    if (hours !== "00" || minutes !== "00") zone = `${sign}${hours}${minutes === "00" ? "" : `:${minutes}`}`;
  }
  return `${year}-${parts[0]}-${parts[1]}T${parts[2]}:${parts[3]}:${parts[4]}${zone}`;
}

export function textHtmlMetadata(metadata: (key: string) => string | undefined): string {
  let html = `<title>${escapeXml(metadata("Title") ?? "")}</title>\n`;
  for (const name of [...infoNames, ...dateNames]) {
    const raw = metadata(name) ?? "";
    const value = dateNames.includes(name) ? pdfDate(raw) : raw;
    if (value) html += `<meta name="${name}" content="${escapeXml(value)}"/>\n`;
  }
  return html;
}

/** Shared HTML envelope with bounded metadata escaping. */
export async function* streamTextHtmlStart(metadata: (key: string) => AsyncIterable<string>, element: "pre" | "doc"): AsyncGenerator<Uint8Array, void, void> {
  const encoder = new TextEncoder();
  yield encoder.encode('<!DOCTYPE html PUBLIC "-//W3C//DTD XHTML 1.0 Transitional//EN" "http://www.w3.org/TR/xhtml1/DTD/xhtml1-transitional.dtd"><html xmlns="http://www.w3.org/1999/xhtml">\n<head>\n');
  yield encoder.encode('<title>'); for await (const part of metadata("Title")) yield* escaped(part); yield encoder.encode('</title>\n');
  for (const name of infoNames) {
    let opened = false;
    for await (const part of metadata(name)) {
      if (!part) continue;
      if (!opened) { yield encoder.encode(`<meta name="${name}" content="`); opened = true; }
      yield* escaped(part);
    }
    if (opened) yield encoder.encode('"/>\n');
  }
  for (const name of dateNames) {
    let raw = "";
    for await (const part of metadata(name)) {
      raw += part.slice(0, 32 - raw.length);
      if (raw.length === 32) break;
    }
    const value = pdfDate(raw);
    if (value) yield encoder.encode(`<meta name="${name}" content="${value}"/>\n`);
  }
  yield encoder.encode(`</head>\n<body>\n<${element}>\n`);
}
/** Escape bounded UTF-8 fragments without changing HTML envelope line endings. */
export async function* streamTextHtml(input: AsyncIterable<Uint8Array>, metadata: (key: string) => AsyncIterable<string>): AsyncGenerator<Uint8Array, void, void> {
  const decoder = new TextDecoder();
  yield* streamTextHtmlStart(metadata, "pre");
  for await (const bytes of input) yield* escaped(decoder.decode(bytes, { stream: true }));
  yield* escaped(decoder.decode());
  yield new TextEncoder().encode('</pre>\n</body>\n</html>\n');
}
