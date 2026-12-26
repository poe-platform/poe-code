import { utf8ByteLength, utf8Encoder, encodeBase64, decodeBase64 } from "safe-bash-query-engine/bytes";
import type { YAMLSeq } from "yaml";
import { decodeXml, xmlDefaults, type XmlPreferences } from "./xml.js";
import { decodeDocuments, inspectNode, type Candidate, type NativeDocument, type YamlModule } from "./nodes.js";
import { encodeNative } from "./native-encoder.js";
import { MikeError, type NativeWork } from "./native-work.js";
import { parseTomlDocument } from "./toml.js";
import { YqLedger } from "./accounting.js";
import { Decimal, numberText } from "safe-bash-query-engine/numbers";

import { encodeConfig } from "./config-encoder.js";
import { decodeLiteral } from "./literal-codecs.js";

export type MikeFormat = "hcl" | "kyaml" | "yaml" | "json" | "csv" | "tsv" | "props" | "xml" | "ini" | "toml" | "base64" | "uri" | "shell" | "lua";

type Value = null | boolean | number | bigint | string | Value[] | { [key: string]: Value };
function mapping(value: Value): value is { [key: string]: Value } { return value !== null && typeof value === "object" && !Array.isArray(value); }

async function properties(text: string, work: NativeWork): Promise<Value> {
  let nodes = 0;
  const admit = (count: number) => {
    if (count > work.limits.maxParserNodes - nodes) throw new MikeError("yq limit exceeded: maxParserNodes");
    work.node(count);
    nodes += count;
  };
  admit(1);
  const result: { [key: string]: Value } = Object.create(null);
  let offset = 0;
  while (offset < text.length) {
    { const t = work.tick(); if (t) await t; }
    if (" \t\f\r\n".includes(text[offset]!)) { offset++; continue; }
    if (text[offset] === "#" || text[offset] === "!") {
      while (offset < text.length && text[offset] !== "\r" && text[offset] !== "\n") {
        offset++;
        { const t = work.tick(); if (t) await t; }
      }
      continue;
    }
    let key = "", value = "";
    let state: "key" | "separator" | "value" = "key", separator = false;
    while (offset < text.length) {
      { const t = work.tick(); if (t) await t; }
      let char = text[offset++]!;
      if (char === "\r" || char === "\n") break;
      if (state === "separator") {
        if (" \t\f".includes(char)) continue;
        if (!separator && (char === ":" || char === "=")) { separator = true; continue; }
        state = "value";
      }
      if (state === "key" && " \t\f:=".includes(char)) {
        state = "separator";
        separator = char === ":" || char === "=";
        continue;
      }
      if (char === "\\") {
        if (offset === text.length) throw new MikeError("invalid props entry: premature EOF");
        char = text[offset++]!;
        { const t = work.tick(); if (t) await t; }
        // Only values continue across physical lines; their indentation is ignored.
        if (state === "value" && (char === "\r" || char === "\n")) {
          while (offset < text.length && " \t\f".includes(text[offset]!)) {
            offset++;
            { const t = work.tick(); if (t) await t; }
          }
          continue;
        }
        if (char === "u") {
          const hex = text.slice(offset, offset + 4);
          if (!/^[\da-fA-F]{4}$/.test(hex)) throw new MikeError("invalid props entry: invalid unicode literal");
          offset += 4;
          { const t = work.tick(4); if (t) await t; }
          const code = parseInt(hex, 16);
          // Native properties escapes represent individual Unicode scalars.
          char = code >= 0xd800 && code <= 0xdfff ? "\ufffd" : String.fromCodePoint(code);
        } else if (char === "n") char = "\n";
        else if (char === "r") char = "\r";
        else if (char === "t") char = "\t";
        else if (char === "f") char = "\f";
      }
      if (state === "key") key += char;
      else value += char;
    }
    // Check the whole path's depth before materializing it.
    let depth = 1;
    work.depth(depth);
    for (let index = 0; index < key.length; index++) {
      { const t = work.tick(); if (t) await t; }
      if (key[index] !== ".") continue;
      work.depth(++depth);
    }
    let target: Value[] | { [key: string]: Value } = result;
    let start = 0;
    while (true) {
      { const t = work.tick(); if (t) await t; }
      const dot = key.indexOf(".", start);
      const component = key.slice(start, dot < 0 ? key.length : dot);
      let child: Value | undefined = Array.isArray(target) ? target[Number(component)] : target[component];
      if (dot < 0 || child == null || typeof child !== "object") {
        if (Array.isArray(target)) {
          if (!/^\d+$/.test(component)) throw new MikeError(`invalid props array index: ${component}`);
          const index = Number(component);
          // Admit every sparse slot before growing the array.
          admit(Math.max(1, index + 1 - target.length));
          if (!Number.isSafeInteger(index) || index >= 0xffffffff) throw new MikeError(`invalid props array index: ${component}`);
          while (target.length < index) {
            { const t = work.tick(); if (t) await t; }
            target.push(null);
          }
        } else admit(Object.hasOwn(target, component) ? 1 : 2);
        const nextDot = key.indexOf(".", dot + 1);
        child = dot < 0 ? value
          : /^\d+$/.test(key.slice(dot + 1, nextDot < 0 ? key.length : nextDot)) ? []
          : Object.create(null) as { [key: string]: Value };
        if (Array.isArray(target)) target[Number(component)] = child;
        else target[component] = child;
      }
      if (child === null || typeof child !== "object") break;
      target = child;
      start = dot + 1;
    }
  }
  return result;
}

async function table(text: string, delimiter: string, yaml: YamlModule, work: NativeWork): Promise<YAMLSeq> {
  const rows: string[][] = [];
  let row: string[] = [], field = "", quoted = false, closed = false;
  const cell = () => { if (utf8ByteLength(field) > work.limits.maxScalarBytes) throw new MikeError("yq limit exceeded: maxScalarBytes"); row.push(field); field = ""; closed = false; };
  for (let index = 0; index < text.length; index++) {
    { const t = work.tick(); if (t) await t; }
    const char = text[index]!;
    if (quoted) {
      if (char === '"') { if (text[index + 1] === '"') { field += '"'; index++; } else { quoted = false; closed = true; } }
      else field += char;
    } else if (char === '"' && field === "" && !closed) quoted = true;
    else if (char === delimiter) cell();
    else if (char === "\n" || char === "\r") { cell(); rows.push(row); row = []; if (char === "\r" && text[index + 1] === "\n") index++; }
    else { if (closed || char === '"') throw new MikeError("invalid delimited input"); field += char; }
    if (rows.length + row.length > work.limits.maxParserNodes) throw new MikeError("yq limit exceeded: maxParserNodes");
  }
  if (quoted) throw new MikeError("unterminated quoted field");
  if (field || row.length || closed) { cell(); rows.push(row); }
  const headers = rows.shift() ?? [];
  const result = new yaml.YAMLSeq();
  for (const cells of rows) {
    { const t = work.tick(); if (t) await t; }
    if (cells.length !== headers.length) throw new MikeError("wrong number of fields");
    const item = new yaml.YAMLMap();
    for (let index = 0; index < cells.length; index++) {
      { const t = work.tick(); if (t) await t; }
      const parsed = yaml.parseDocument(cells[index]!, { schema: "core" });
      const value = parsed.contents === null && cells[index]!.trim() === "" ? null
        : !parsed.errors.length && yaml.isScalar(parsed.contents) && typeof parsed.contents.value !== "string" ? parsed.contents.value : cells[index]!;
      item.items.push(new yaml.Pair(new yaml.Scalar(headers[index]!), new yaml.Scalar(value)));
    }
    result.items.push(item);
  }
  return result;
}

export async function decodeFormat(text: string, filename: string, fileIndex: number, format: MikeFormat, yaml: YamlModule, work: NativeWork, accept: (document: NativeDocument) => Promise<void>, xml: XmlPreferences = xmlDefaults): Promise<void> {
  if (format === "yaml" || format === "json" || format === "kyaml") { await decodeDocuments(text, filename, fileIndex, format === "kyaml" ? "yaml" : format, yaml, work, accept); return; }
  if (utf8ByteLength(text) > work.limits.maxDocumentBytes) throw new MikeError("yq limit exceeded: maxDocumentBytes");
  let value!: Value;
  let document: NativeDocument | undefined;
  try {
    if (format === "hcl" || format === "lua") {
      const doc = new yaml.Document(await decodeLiteral(text, format, yaml, work));
      await inspectNode(doc.contents!, yaml, work, true);
      work.document();
      document = { doc, filename, fileIndex, documentIndex: 0, format: "yaml" };
    }
    else if (format === "csv" || format === "tsv") {
      const doc = new yaml.Document(await table(text, format === "csv" ? "," : "\t", yaml, work));
      await inspectNode(doc.contents!, yaml, work, true);
      work.document();
      document = { doc, filename, fileIndex, documentIndex: 0, format: "json" };
    }
    else if (format === "base64") {
      const clean = text.split("\n").join("").split("\r").join("");
      let data: Uint8Array;
      try { data = decodeBase64(clean); }
      catch { throw new MikeError("invalid base64 input"); }
      if (encodeBase64(data) !== clean) throw new MikeError("invalid base64 input");
      value = new TextDecoder("utf-8", { fatal: true }).decode(data);
    } else if (format === "uri") value = decodeURIComponent(text.split("+").join(" "));
    else if (format === "xml") {
      const doc = new yaml.Document(await decodeXml(text, yaml, work, xml));
      await inspectNode(doc.contents!, yaml, work, true);
      work.document();
      document = { doc, filename, fileIndex, documentIndex: 0, format: "yaml" };
    } else if (format === "toml") {
      const parsed = await parseTomlDocument(text, { charge: async units => { const t = work.tick(units); if (t) await t; }, assertOpen: () => work.assertOpen() }, new YqLedger(), utf8ByteLength(text));
      const doc = new yaml.Document(parsed, (_key, item: unknown) => {
        if (!(item instanceof Decimal)) return item;
        const source = numberText(item);
        if (utf8ByteLength(source) > work.limits.maxScalarBytes) throw new MikeError("yq limit exceeded: maxScalarBytes");
        const float = source.includes(".") || source.includes("e") || source.includes("E");
        const node = new yaml.Scalar(float ? item.double : BigInt(source));
        node.source = source;
        if (float) node.minFractionDigits = 0;
        return node;
      });
      await inspectNode(doc.contents!, yaml, work, true);
      work.document();
      document = { doc, filename, fileIndex, documentIndex: 0, format: "json" };
    } else if (format === "props") value = await properties(text, work);
    else if (format === "ini") {
      value = Object.create(null) as { [key: string]: Value };
      let section = value;
      for (const source of text.split("\n")) {
        { const t = work.tick(source.length + 1); if (t) await t; }
        const line = source.trim();
        if (!line || line.startsWith("#") || line.startsWith(";") || line.startsWith("!")) continue;
        if (line.startsWith("[") && line.endsWith("]")) {
          const name = line.slice(1, -1), existing = value[name];
          section = existing !== null && typeof existing === "object" && !Array.isArray(existing)
            ? existing : Object.create(null) as { [key: string]: Value };
          value[name] = section;
          continue;
        }
        let equal = line.indexOf("="); if (equal < 0) equal = line.indexOf(":");
        if (equal < 0) throw new MikeError(`invalid ${format} entry`);
        let entry = line.slice(equal + 1);
        // Native INI parsing removes comments before checking quote wrappers.
        const comment = entry.search(/[#;]/);
        if (comment >= 0) entry = entry.slice(0, comment);
        entry = entry.trim();
        const quote = entry[0];
        if ((quote === "'" || quote === '"') && entry.length >= 2 && entry.indexOf(quote, 1) === entry.length - 1) entry = entry.slice(1, -1);
        section[line.slice(0, equal).trim()] = entry;
      }
    } else throw new MikeError(`format '${format}' does not support decoding`);
  } catch (error) { if (error instanceof MikeError) throw error; throw new MikeError(`bad ${format} input: ${error instanceof Error ? error.message : String(error)}`); }
  // Use the native node admission path so every codec shares its quotas.
  if (document) await accept(document);
  else await decodeDocuments(JSON.stringify(value), filename, fileIndex, "json", yaml, work, accept);
}

export async function encodeFormat(candidate: Candidate, format: MikeFormat, yaml: YamlModule, work: NativeWork, indent = 2, xml: XmlPreferences = xmlDefaults): Promise<string> {
  if (format === "hcl" || format === "kyaml") return encodeConfig(candidate, format, yaml, work, indent);
  const encoded = await encodeNative(candidate, { format: "json", indent: 0, unwrap: false, compactSequence: false }, yaml, work);
  const value = JSON.parse(encoded, (_key: string, item: Value, context?: { source: string }) => {
    if (typeof item !== "number" || Number.isSafeInteger(item)) return item;
    const source = context!.source;
    return source.includes(".") || source.includes("e") || source.includes("E") ? item : BigInt(source);
  }) as Value;
  const json = (item: Value): string => {
    if (typeof item === "bigint") return String(item);
    if (Array.isArray(item)) return `[${item.map(json).join(",")}]`;
    if (mapping(item)) return `{${Object.entries(item).map(([key, child]) => `${JSON.stringify(key)}:${json(child)}`).join(",")}}`;
    return JSON.stringify(item);
  };
  const chunks: string[] = [];
  let size = 0;
  const append = (text: string) => { const bytes = utf8ByteLength(text); if (bytes > work.limits.maxOutputBytes - size) throw new MikeError("yq limit exceeded: maxOutputBytes"); size += bytes; chunks.push(text); };
  const primitive = (item: Value) => item === null ? "" : typeof item === "object" ? json(item) : String(item);
  if (format === "base64" || format === "uri") {
    if (typeof value !== "string") throw new MikeError(`${format} encoding requires a string`);
    append(format === "base64" ? encodeBase64(utf8Encoder.encode(value)) : encodeURIComponent(value).split("%20").join("+").split("!").join("%21").split("'").join("%27").split("(").join("%28").split(")").join("%29").split("*").join("%2A"));
  } else if (format === "csv" || format === "tsv") {
    if (!Array.isArray(value)) throw new MikeError("CSV/TSV encoding requires an array");
    const delimiter = format === "csv" ? "," : "\t";
    const headers = mapping(value[0] ?? null) ? Object.keys(value[0] as object) : undefined;
    const row = (cells: Value[]) => { append(cells.map(item => { const text = primitive(item); return text.includes(delimiter) || text.includes('"') || text.includes("\n") || text.includes("\r") ? '"' + text.split('"').join('""') + '"' : text; }).join(delimiter) + "\n"); };
    if (headers) row(headers);
    if (yaml.isSeq(candidate.node) && candidate.node.items.every(item => yaml.isScalar(item))) {
      const cells = candidate.node.items.map(item => {
        const node = item as import("yaml").Scalar;
        const text = node.value == null ? "" : typeof node.value === "string" ? node.value : node.source ?? String(node.value);
        return text.includes(delimiter) || text.includes('"') || text.includes("\n") || text.includes("\r") ? '"' + text.split('"').join('""') + '"' : text;
      });
      append(cells.join(delimiter) + "\n");
      return chunks.join("");
    }
    for (const item of value) { { const t = work.tick(); if (t) await t; } if (headers && mapping(item)) row(headers.map(key => item[key] ?? null)); else if (Array.isArray(item)) row(item); else throw new MikeError("CSV/TSV rows must be arrays or maps"); }
  } else if (format === "lua") {
    const write = async (item: Value, depth: number): Promise<void> => {
      { const t = work.tick(); if (t) await t; } work.depth(depth);
      if (item === null) { append("nil"); return; }
      if (typeof item !== "object") { append(json(item)); return; }
      append("{\n");
      for (const [key, child] of Object.entries(item)) { append("\t".repeat(depth + 1)); if (!Array.isArray(item)) append(`[${JSON.stringify(key)}] = `); await write(child, depth + 1); append(";\n"); }
      append("\t".repeat(depth) + "}");
    };
    append("return "); await write(value, 0); append(";\n");
  } else if (format === "xml") {
    const escape = (text: string) => text.split("&").join("&amp;").split("<").join("&lt;").split(">").join("&gt;").split('"').join("&quot;");
    const write = async (name: string, item: Value, depth: number): Promise<void> => {
      { const t = work.tick(); if (t) await t; } work.depth(depth);
      if (name.startsWith(xml.xmlProcInstPrefix)) {
        const target = name.slice(xml.xmlProcInstPrefix.length);
        const body = primitive(item);
        if (!target || Array.from(target).some(char => " <>/\t\r\n=\"'?".includes(char)) || body.includes("?>")) throw new MikeError("invalid XML processing instruction");
        append(`<?${target}${body ? ` ${body}` : ""}?>${depth === 0 ? "\n" : ""}`);
        return;
      }
      if (!name) throw new MikeError("invalid XML element name");
      for (const char of name) if (" <>/\t\r\n=\"'".includes(char)) throw new MikeError("invalid XML element name");
      if (Array.isArray(item)) {
        for (const [index, child] of item.entries()) {
          if (index && indent) append("\n" + " ".repeat(depth * indent));
          await write(name, child, depth);
        }
        return;
      }
      append(`<${name}`);
      if (mapping(item)) for (const [key, child] of Object.entries(item)) if (key.startsWith(xml.xmlAttributePrefix) && key !== xml.xmlContentName && !key.startsWith(xml.xmlProcInstPrefix)) append(` ${key.slice(xml.xmlAttributePrefix.length)}="${escape(primitive(child))}"`);
      append(">");
      if (mapping(item)) {
        const children = Object.entries(item).filter(([key]) => key === xml.xmlContentName || key.startsWith(xml.xmlProcInstPrefix) || !key.startsWith(xml.xmlAttributePrefix));
        let childElement = false;
        for (const [key, child] of children) {
          if (key === xml.xmlContentName) append(escape(Array.isArray(child) || mapping(child) ? "" : primitive(child)));
          else {
            if (!key.startsWith(xml.xmlProcInstPrefix)) {
              if (indent) append("\n" + " ".repeat((depth + 1) * indent));
              childElement = true;
            }
            await write(key, child, depth + 1);
          }
        }
        if (childElement && indent) append("\n" + " ".repeat(depth * indent));
      } else append(escape(primitive(item)));
      append(`</${name}>`);
    };
    if (!mapping(value)) throw new MikeError("XML encoding requires a map");
    const declaration = xml.xmlProcInstPrefix + "xml";
    if (Object.hasOwn(value, declaration)) await write(declaration, value[declaration]!, 0);
    let element = false;
    for (const [key, item] of Object.entries(value)) {
      if (key === declaration) continue;
      if (!key.startsWith(xml.xmlProcInstPrefix)) {
        if (element && indent) append("\n");
        element = true;
      }
      await write(key, item, 0);
    }
    append("\n");
  } else {
    if (!mapping(value)) throw new MikeError(`${format} encoding requires a map`);
    const flattened: [string, Value][] = [];
    const flatten = async (item: Value, path: string[], depth: number): Promise<void> => {
      { const t = work.tick(); if (t) await t; } work.depth(depth);
      if (item !== null && typeof item === "object") { for (const [key, child] of Object.entries(item)) await flatten(child, [...path, key], depth + 1); }
      else flattened.push([path.join(format === "shell" ? "_" : "."), item]);
    };
    if (format === "toml" || format === "ini") {
      const tomlKey = (key: string) => {
        if (!key) return JSON.stringify(key);
        for (const char of key) if (!(char >= "a" && char <= "z" || char >= "A" && char <= "Z" || char >= "0" && char <= "9" || "_-".includes(char))) return JSON.stringify(key);
        return key;
      };
      const iniKey = (key: string) => /["=:]/.test(key) ? "`" + key + "`" : key.includes("`") ? '"""' + key + '"""' : key;
      const iniValue = (item: Value) => {
        const text = item === null ? "null" : primitive(item);
        if (/[\n`]/.test(text)) return '"""' + text + '"""';
        if (/[#;]/.test(text)) return "`" + text + "`";
        // Go's strings.TrimSpace uses Unicode White_Space (unlike JS trim).
        if (/^\p{White_Space}|\p{White_Space}$/u.test(text)) return '"' + text + '"';
        return text;
      };
      const tomlValue = async (item: Value, depth: number): Promise<string> => {
        { const t = work.tick(); if (t) await t; } work.depth(depth);
        if (item === null) return '""';
        if (Array.isArray(item)) {
          const items: string[] = [];
          for (const child of item) items.push(await tomlValue(child, depth + 1));
          return `[${items.join(", ")}]`;
        }
        if (mapping(item)) {
          const entries: string[] = [];
          for (const [key, child] of Object.entries(item)) if (child !== null) entries.push(`${tomlKey(key)} = ${await tomlValue(child, depth + 1)}`);
          return `{ ${entries.join(", ")} }`;
        }
        return json(item);
      };
      const write = async (item: { [key: string]: Value }, path: string[], depth: number): Promise<void> => {
        { const t = work.tick(); if (t) await t; } work.depth(depth);
        const leaves = Object.entries(item).filter(([, child]) => !mapping(child) && (format !== "toml" || child !== null))
          .map(([key, child]): [string, Value] => [format === "toml" ? tomlKey(key) : iniKey(key), child]);
        const width = format === "ini" ? Math.max(0, ...leaves.map(([key]) => utf8ByteLength(key))) : 0;
        if (path.length && (format !== "toml" || leaves.length || Object.keys(item).length === 0)) {
          if (format !== "toml" || size > 0) append("\n");
          append(`[${path.map(key => format === "toml" ? tomlKey(key) : key).join(".")}]\n`);
        }
        for (const [key, child] of leaves) append(`${key}${format === "ini" ? " ".repeat(width - utf8ByteLength(key)) : ""} = ${format === "toml" ? await tomlValue(child, depth + 1) : iniValue(child)}\n`);
        for (const [key, child] of Object.entries(item)) if (mapping(child)) await write(child, [...path, key], depth + 1);
      };
      await write(value, [], 0);
    } else {
      const escapeProperties = (text: string) => text.replaceAll("\\", "\\\\").replaceAll("\t", "\\t").replaceAll("\n", "\\n").replaceAll("\r", "\\r").replaceAll("\f", "\\f");
      await flatten(value, [], 0);
      for (const [key, item] of flattened) {
        if (format === "shell") {
          if (!key) throw new MikeError("invalid shell variable name");
          for (let index = 0; index < key.length; index++) {
            const char = key[index]!;
            if (!(char >= "a" && char <= "z" || char >= "A" && char <= "Z" || char === "_" || index > 0 && char >= "0" && char <= "9")) throw new MikeError("invalid shell variable name");
          }
          const text = primitive(item);
          let safe = text.length > 0;
          for (let index = 0; safe && index < text.length; index++) {
            const char = text[index]!;
            safe = char >= "a" && char <= "z" || char >= "A" && char <= "Z" || char >= "0" && char <= "9" || "_./-".includes(char);
          }
          if (safe) append(`${key}=${text}\n`);
          else {
            append(`${key}='`);
            for (let offset = 0; offset < text.length;) {
              let end = Math.min(offset + 8192, text.length);
              const last = text.charCodeAt(end - 1);
              if (end < text.length && last >= 0xd800 && last <= 0xdbff) end--;
              append(text.slice(offset, end).replaceAll("'", "'\\''"));
              offset = end;
            }
            append("'\n");
          }
        } else {
          const escapedKey = escapeProperties(key).replace(/[ =:]/g, "\\$&");
          const escapedValue = escapeProperties(item === null ? "null" : primitive(item)).replace(/^ /, "\\ ");
          append(`${escapedKey} = ${escapedValue}\n`);
        }
      }
    }
  }
  return chunks.join("");
}
