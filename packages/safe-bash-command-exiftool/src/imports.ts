import type { TagAssignment } from "./png.js";
import { metadataTagName } from "./registry.js";
import type { Resources } from "./resources.js";
import { virtualPath } from "./paths.js";

/** Parse data only. Import paths remain capabilities of the supplied VFS. */
export function importRecords(bytes: Uint8Array, format: "json" | "csv", delimiter: string, cwd: string, resources: Resources): Map<string, (TagAssignment & { group: string })[]> {
  resources.admit("work", bytes.length * (delimiter.length + 16));
  resources.admit("decoded", bytes.length * 2);
  resources.admit("retained", bytes.length * 128 + 1024);
  const text = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  let rows: unknown;
  if (format === "json") rows = JSON.parse(text);
  else {
    const escapes: Readonly<Record<string, string>> = { t: "\t", n: "\n", r: "\r", "\\": "\\" };
    let decoded = "";
    for (let index = 0; index < delimiter.length; index++) {
      if (delimiter[index] === "\\" && Object.hasOwn(escapes, delimiter[index + 1] ?? "")) decoded += escapes[delimiter[++index]!]!;
      else decoded += delimiter[index];
    }
    if (!decoded || decoded.includes("\r") || decoded.includes("\n")) throw new Error("CSV import requires a nonempty field delimiter without line breaks");
    const records: string[][] = [];
    let row: string[] = [], field = "", quoted = false, closed = false;
    for (let index = 0; index < text.length; index++) {
      const char = text[index]!;
      if (quoted) {
        if (char !== '"') field += char;
        else if (text[index + 1] === '"') { field += '"'; index++; }
        else { quoted = false; closed = true; }
      } else if (text.startsWith(decoded, index)) {
        row.push(field); field = ""; closed = false; index += decoded.length - 1;
      } else if (char === "\n" || char === "\r") {
        row.push(field); records.push(row); row = []; field = ""; closed = false;
        if (char === "\r" && text[index + 1] === "\n") index++;
      } else if (char === '"' && field === "" && !closed) quoted = true;
      else {
        if (closed || char === '"') throw new Error("Malformed CSV import field");
        field += char;
      }
    }
    if (quoted) throw new Error("Unclosed CSV import field");
    if (row.length || field || closed) { row.push(field); records.push(row); }
    const headers = records.shift();
    if (!headers?.includes("SourceFile") || new Set(headers.map(name => name.toLowerCase())).size !== headers.length) throw new Error("CSV import requires unique headers including SourceFile");
    rows = records.filter(row => row.length !== 1 || row[0] !== "").map(row => {
      if (row.length !== headers.length) throw new Error("CSV import column count mismatch");
      return Object.fromEntries(headers.map((name, index) => [name, row[index]]));
    });
  }
  if (!Array.isArray(rows)) throw new Error("JSON import requires an array of metadata records");
  const result = new Map<string, (TagAssignment & { group: string })[]>();
  for (const row of rows) {
    resources.admit("work", 1);
    if (!row || typeof row !== "object" || Array.isArray(row) || typeof row.SourceFile !== "string") throw new Error("Import record requires a SourceFile string");
    const file = virtualPath(cwd, row.SourceFile, resources);
    if (result.has(file)) throw new Error("Duplicate import SourceFile: " + row.SourceFile);
    const assignments: (TagAssignment & { group: string })[] = [];
    for (const [key, content] of Object.entries(row)) {
      if (key === "SourceFile") continue;
      const name = metadataTagName(key.slice(key.lastIndexOf(":") + 1));
      if (!name) throw new Error("Import tag not yet supported: " + key);
      for (const value of Array.isArray(content) ? content : [content]) {
        resources.admit("work", key.length + 1);
        if (value === null || value === "") continue;
        if (!["string", "number", "boolean"].includes(typeof value)) throw new Error("Import values must be scalars or lists of scalars");
        assignments.push({ name, group: key.includes(":") ? key.slice(0, key.lastIndexOf(":")) : "", operation: "set", value: String(value) });
      }
    }
    result.set(file, assignments);
  }
  return result;
}
