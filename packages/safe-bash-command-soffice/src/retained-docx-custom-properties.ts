import {decodeXlsxString} from "@poe-code/spreadsheet-engine/codecs/xlsx-strings";
import {openRetainedXmlDocument} from "@poe-code/office-xml";
import type {PagedStorage} from "@poe-code/safe-fs/storage";
import {escapeHtmlText} from "./html-escape.js";
import type {RetainedSofficeContext, SofficeSnapshot} from "./retained-input.js";

/** Decode ST_Xstring once after XML entities, retaining only partial escapes and UTF-16 pairs. */
async function* customString(source: AsyncIterable<Uint8Array>, signal: AbortSignal) {
  const decoder = new TextDecoder("utf-8", {ignoreBOM: true}), encoder = new TextEncoder();
  let pending = "", surrogate = "";
  for await (const bytes of source) {
    signal.throwIfAborted();
    pending += decoder.decode(bytes, {stream: true});
    let end = 0;
    while (end < pending.length - 6)
      end += pending[end] === "_" && decodeXlsxString(pending.slice(end, end + 7)).length === 1 ? 7 : 1;
    let decoded = surrogate + decodeXlsxString(pending.slice(0, end));
    pending = pending.slice(end);
    // Encoding a high surrogate before the next chunk would replace it with U+FFFD.
    const last = decoded.charCodeAt(decoded.length - 1);
    surrogate = last >= 0xd800 && last <= 0xdbff ? decoded.slice(-1) : "";
    if (surrogate) decoded = decoded.slice(0, -1);
    const output = encoder.encode(decoded);
    for (let at = 0; at < output.length; at += 16384) {
      signal.throwIfAborted();
      yield output.subarray(at, at + 16384);
    }
  }
  signal.throwIfAborted();
  const tail = encoder.encode(surrogate + decodeXlsxString(pending + decoder.decode()));
  if (tail.length) yield tail;
}

/** Stream typed custom properties without normalizing integer types for an output format. */
export async function* docxCustomProperties(storage: PagedStorage, source: SofficeSnapshot, context: RetainedSofficeContext): AsyncGenerator<{name: AsyncIterable<Uint8Array>; type: string; value: string | AsyncIterable<Uint8Array>}> {
  const {signal} = context;
  const xml = await openRetainedXmlDocument((async function* () {
    for (let at = 0; at < source.size; at += 16384) {
      signal.throwIfAborted();
      yield new Uint8Array(await storage.read(source.position + at, Math.min(16384, source.size - at)));
    }
  })(), {signal, workingStorage: {fs: context.fs, directory: context.cwd}});
  const small = async (source: AsyncIterable<Uint8Array>) => {
    let value = "";
    for await (const bytes of source) {
      if (value.length + bytes.length > 128) return "";
      value += new TextDecoder().decode(bytes);
    }
    return value;
  };
  try {
    const namespace = "http://schemas.openxmlformats.org/officeDocument/2006/custom-properties";
    if (await small(xml.raw(xml.root.localName)) !== "Properties" || await small(xml.namespace(xml.root)) !== namespace) return;
    for await (const property of xml.children(xml.root)) {
      signal.throwIfAborted();
      if (property.kind !== "element" || await small(xml.raw(property.localName)) !== "property" || await small(xml.namespace(property)) !== namespace) continue;
      let name;
      for await (const attribute of xml.attributes(property)) if (await small(xml.raw(attribute.name)) === "name") name = attribute;
      if (!name) continue;
      for await (const value of xml.children(property)) {
        if (value.kind !== "element" || await small(xml.namespace(value)) !== "http://schemas.openxmlformats.org/officeDocument/2006/docPropsVTypes") continue;
        const type = await small(xml.raw(value.localName));
        const propertyType = ["lpwstr", "lpstr", "bstr"].includes(type) ? "string"
          : ["i1", "i2", "i4", "i8", "int", "ui1", "ui2", "ui4", "ui8", "uint"].includes(type) ? "integer"
          : ["r4", "r8", "decimal"].includes(type) ? "float"
          : type === "bool" ? "boolean" : type === "filetime" || type === "date" ? "date" : undefined;
        if (!propertyType) continue;
        let scalar = propertyType === "string" ? "" : (await small(xml.text(value))).trim();
        if (propertyType !== "string" && !scalar) continue;
        if (propertyType === "boolean") {
          if (!["true", "false", "1", "0"].includes(scalar)) continue;
          scalar = scalar === "true" || scalar === "1" ? "true" : "false";
        }
        if (propertyType === "date" && scalar[10] === "T" && ["+", "-"].includes(scalar.at(-6) ?? "") && scalar.at(-3) === ":") {
          const date = new Date(scalar);
          if (Number.isFinite(date.getTime())) {
            // Normalize the offset but retain sub-millisecond precision verbatim.
            const fraction = scalar.indexOf(".", 16);
            scalar = date.toISOString().slice(0, -5) + (fraction < 0 ? "" : scalar.slice(fraction, -6)) + "Z";
          }
        }
        yield {name: xml.text(name), type: propertyType, value: propertyType === "string" ? customString(xml.text(value), signal) : scalar};
        break;
      }
    }
  } finally {await xml.close();}
}

/** Retain typed ODF metadata fragments, like retained character-style definitions. */
export async function retainDocxCustomProperties(storage: PagedStorage, source: SofficeSnapshot, context: RetainedSofficeContext): Promise<SofficeSnapshot> {
  const {signal} = context;
  const result = {position: storage.allocate(0), size: 0}, encoder = new TextEncoder();
  const append = async (text: string) => {
    const bytes = encoder.encode(text);
    for (let at = 0; at < bytes.length; at += 16384) {
      signal.throwIfAborted();
      const chunk = bytes.subarray(at, at + 16384);
      await storage.append(chunk); result.size += chunk.length;
    }
  };
  const escaped = async (source: AsyncIterable<Uint8Array>, attribute = false) => {
    const decoder = new TextDecoder("utf-8", {ignoreBOM: true});
    const escape = (value: string) => {
      value = escapeHtmlText(value).replaceAll("\r", "&#13;");
      return attribute ? value.replaceAll("\n", "&#10;").replaceAll("\t", "&#9;") : value;
    };
    for await (const bytes of source) await append(escape(decoder.decode(bytes, {stream: true})));
    await append(escape(decoder.decode()));
  };
  for await (const property of docxCustomProperties(storage, source, context)) {
    const odfType = property.type === "integer" ? "float" : property.type;
    await append('<meta:user-defined meta:name="');
    await escaped(property.name, true);
    await append(`"${odfType === "string" ? "" : ` meta:value-type="${odfType}"`}>`);
    if (typeof property.value !== "string") await escaped(property.value);
    else {
      // Keep numeric precision in the XML value; only ODF normalizes the type to float.
      const scalar = odfType === "date" && property.value.endsWith("Z") ? property.value.slice(0, -1) : property.value;
      await append(escapeHtmlText(scalar));
    }
    await append("</meta:user-defined>");
  }
  return result;
}
