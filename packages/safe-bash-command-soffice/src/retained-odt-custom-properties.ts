import {openRetainedXmlDocument} from "@poe-code/office-xml";
import type {PagedStorage} from "@poe-code/safe-fs/storage";
import {escapeHtmlText} from "./html-escape.js";
import type {RetainedSofficeContext, SofficeSnapshot} from "./retained-input.js";

/** Retain the DOCX custom part in bounded storage, independent of body field caches. */
export async function retainOdtCustomProperties(storage: PagedStorage, source: SofficeSnapshot, context: RetainedSofficeContext): Promise<SofficeSnapshot> {
  const {signal} = context, encoder = new TextEncoder();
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
  const result = {position: storage.allocate(0), size: 0};
  const append = async (value: string) => {
    const bytes = encoder.encode(value);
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
  try {
    const namespace = "urn:oasis:names:tc:opendocument:xmlns:meta:1.0";
    let id = 2;
    for await (const property of xml.elements(xml.root)) {
      signal.throwIfAborted();
      if (await small(xml.raw(property.localName)) !== "user-defined" || await small(xml.namespace(property)) !== namespace) continue;
      let name, type = "string";
      for await (const attribute of xml.attributes(property)) {
        if (await small(xml.namespace(attribute)) !== namespace) continue;
        const localName = await small(xml.raw(attribute.localName));
        if (localName === "name") name = attribute;
        if (localName === "value-type") type = await small(xml.text(attribute));
      }
      if (!name || !["string", "float", "boolean", "date"].includes(type)) continue;
      let scalar = type === "string" ? "" : (await small(xml.text(property))).trim();
      if (type !== "string" && !scalar) continue;
      if (type === "boolean") {
        if (!["true", "false", "1", "0"].includes(scalar)) continue;
        scalar = scalar === "true" || scalar === "1" ? "1" : "0";
      }
      if (type === "date") {
        if (scalar.length === 10) scalar += "T00:00:00";
        // A timezone-free ODF timestamp retains its wall clock, independent of the host zone.
        if (!scalar.endsWith("Z") && !["+", "-"].includes(scalar.at(-6) ?? "")) scalar += "Z";
        const date = new Date(scalar);
        if (!Number.isFinite(date.getTime())) continue;
        if (!scalar.endsWith("Z")) {
          const fraction = scalar.indexOf(".", 16);
          scalar = date.toISOString().slice(0, -5) + (fraction < 0 ? "" : scalar.slice(fraction, -6)) + "Z";
        }
      }
      const valueType = type === "string" ? "lpwstr" : type === "float" ? "r8" : type === "boolean" ? "bool" : "filetime";
      if (id === 2) await append('<Properties xmlns="http://schemas.openxmlformats.org/officeDocument/2006/custom-properties" xmlns:vt="http://schemas.openxmlformats.org/officeDocument/2006/docPropsVTypes">');
      await append(`<property fmtid="{D5CDD505-2E9C-101B-9397-08002B2CF9AE}" pid="${id++}" name="`);
      await escaped(xml.text(name), true);
      await append(`"><vt:${valueType}>`);
      if (type === "string") await escaped(xml.text(property));
      else await append(escapeHtmlText(scalar));
      await append(`</vt:${valueType}></property>`);
    }
    if (result.size) await append("</Properties>");
    return result;
  } finally {await xml.close();}
}
