import type { MetadataTag } from "./png.js";
import type { Resources } from "./resources.js";

/** Invocation-owned table. CSV values bypass Printable and retain NUL bytes. */
export class CsvTable {
  private readonly headers = new Map<string, { name: string; found: boolean }>();
  private readonly records: { file: string; fields: Map<string, string> }[] = [];
  private sortHeaders = false;
  private readonly delimiter: string;

  constructor(private readonly resources: Resources, private readonly missing: boolean,
    names: readonly string[], delimiter = ",") {
    resources.admit("work", delimiter.length * 4 + 1);
    resources.admit("decoded", delimiter.length * 2);
    resources.admit("retained", delimiter.length * 4 + 32);
    const escapes: Readonly<Record<string, string>> = { t: "\t", n: "\n", r: "\r", "\\": "\\" };
    let decoded = "";
    for (let index = 0; index < delimiter.length; index++) {
      const character = delimiter[index]!;
      const next = delimiter[index + 1];
      if (character === "\\" && next !== undefined && Object.hasOwn(escapes, next)) {
        decoded += escapes[next]; index++;
      } else decoded += character;
    }
    this.delimiter = decoded;
    for (const name of names) {
      resources.admit("work", name.length * 2 + 1);
      resources.admit("retained", name.length * 4 + 128);
      const key = name.toLowerCase();
      if (key !== "sourcefile" && !this.headers.has(key)) this.headers.set(key, { name, found: missing });
    }
  }

  add(file: string, tags: readonly MetadataTag[]): void {
    this.resources.admit("work", file.length + tags.length);
    this.resources.admit("retained", file.length * 2 + 256);
    const fields = new Map<string, string>();
    for (const tag of tags) {
      this.resources.admit("work", tag.name.length * 2 + tag.value.length + 1);
      this.resources.admit("retained", (tag.name.length + tag.value.length) * 4 + 256);
      const key = tag.name.toLowerCase();
      if (key === "sourcefile") continue;
      if (!this.headers.has(key)) {
        if (this.records.length) this.sortHeaders = true;
        this.headers.set(key, { name: tag.name, found: true });
      } else {
        this.headers.set(key, { name: tag.name, found: true });
      }
      fields.set(key, tag.value);
    }
    this.records.push({ file, fields });
  }

  render(): string {
    const extent = [...this.headers.keys()].reduce((total, key) => total + key.length + 1, 0);
    this.resources.admit("work", extent * (this.headers.size + 1) + this.records.length * (this.headers.size + 1));
    this.resources.admit("retained", this.headers.size * 64 + this.records.length * 32);
    const columns = [...this.headers].filter(([, header]) => header.found);
    if (this.sortHeaders) columns.sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0);
    const separators = (this.records.length + 1) * (columns.length * this.delimiter.length + 1);
    this.resources.admit("output", (separators + "SourceFile".length) * 3);
    this.resources.admit("retained", separators * 10);
    this.resources.admit("work", separators * 2);
    const quote = (value: string): string => {
      this.resources.admit("work", value.length * (this.delimiter.length + 4) + 1);
      let quoted = value.includes(this.delimiter), quotes = 0;
      for (const character of value) {
        if (character === '"') { quotes++; quoted = true; }
        if (character === "\n" || character === "\r") quoted = true;
      }
      const whitespace = (character: string): boolean => " \t\n\r\f\v\u0085\u00A0\u1680\u2000\u2001\u2002\u2003\u2004\u2005\u2006\u2007\u2008\u2009\u200A\u2028\u2029\u202F\u205F\u3000".includes(character);
      if (value.length && (whitespace(value[0]!) || whitespace(value[value.length - 1]!))) quoted = true;
      const length = value.length + quotes + (quoted ? 2 : 0);
      // Reserve escaped UTF-8 output, intermediate strings and final encoding
      // before allocating. The command writes this already-admitted CSV once.
      this.resources.admit("output", length * 3);
      this.resources.admit("retained", length * 10 + 16);
      if (!quoted) return value;
      let text = '"';
      for (const character of value) text += character === '"' ? '""' : character;
      return text + '"';
    };
    const lines = [["SourceFile", ...columns.map(([, header]) => quote(header.name))].join(this.delimiter)];
    for (const record of this.records) {
      this.resources.admit("retained", (columns.length + 1) * 16);
      lines.push([quote(record.file), ...columns.map(([key]) => quote(record.fields.get(key) ?? (this.missing ? "-" : "")))].join(this.delimiter));
    }
    const size = lines.reduce((total, line) => total + line.length + 1, 0);
    this.resources.admit("work", size * 2);
    this.resources.admit("retained", size * 4);
    return lines.join("\n") + "\n";
  }
}
