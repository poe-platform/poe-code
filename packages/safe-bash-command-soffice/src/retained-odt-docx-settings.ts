import {openRetainedXmlDocument, type RetainedXml} from "@poe-code/office-xml";
import type {PagedStorage} from "@poe-code/safe-fs/storage";
import {RetainedSpans} from "./retained-spans.js";
import type {SpanMap} from "./retained-office-xml.js";
import {escapeHtmlText} from "./html-escape.js";
import type {RetainedSofficeContext, SofficeSnapshot} from "./retained-input.js";

/** Keep document-wide user declarations in settings even when the body never references them. */
export async function retainOdtDocxSettings(source: RetainedXml, storage: PagedStorage, context: RetainedSofficeContext, properties: string, values: SpanMap): Promise<SofficeSnapshot> {
  const {signal} = context;
  // Other conversions also accept empty and legacy namespace-free input.
  // Resolve namespaces only when there are user declarations to retain.
  let declarations = false;
  for await (const token of source.tokens()) {
    signal.throwIfAborted();
    if (token.kind !== "start-name") continue;
    let name = "";
    const length = Math.min(16, token.range.length);
    for await (const bytes of source.read({start: token.range.start + token.range.length - length, length})) name += new TextDecoder().decode(bytes);
    if (name === "user-field-decl" || name.endsWith(":user-field-decl")) {declarations = true; break;}
  }
  const xml = declarations ? await openRetainedXmlDocument(source.read({start: 0, length: source.byteLength}), {signal, workingStorage: {fs: context.fs, directory: context.cwd}}) : undefined;
  const result = new RetainedSpans(storage, signal), encoder = new TextEncoder();
  const append = async (value: string) => {
    const bytes = encoder.encode(value);
    for (let at = 0; at < bytes.length; at += 16384) {
      signal.throwIfAborted();
      const chunk = bytes.subarray(at, at + 16384);
      await result.add({position: await storage.append(chunk), size: chunk.length});
    }
  };
  const small = async (source: AsyncIterable<Uint8Array>) => {
    let value = "";
    for await (const bytes of source) {
      if (value.length + bytes.length > 128) return "";
      value += new TextDecoder().decode(bytes);
    }
    return value;
  };
  const retain = async (source: AsyncIterable<Uint8Array>) => {
    const span = {position: storage.allocate(0), size: 0};
    for await (const bytes of source) for (let at = 0; at < bytes.length; at += 16384) {
      signal.throwIfAborted();
      const chunk = bytes.subarray(at, at + 16384);
      await storage.append(chunk); span.size += chunk.length;
    }
    return span;
  };
  const escaped = async (source: AsyncIterable<Uint8Array>) => {
    const decoder = new TextDecoder("utf-8", {ignoreBOM: true});
    const escape = (value: string) => escapeHtmlText(value).replaceAll("\r", "&#13;").replaceAll("\n", "&#10;").replaceAll("\t", "&#9;");
    for await (const bytes of source) await append(escape(decoder.decode(bytes, {stream: true})));
    await append(escape(decoder.decode()));
  };
  try {
    await append(`<w:settings xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">${properties}`);
    let variables = false;
    if (xml) for await (const declaration of xml.elements(xml.root)) {
      signal.throwIfAborted();
      if (await small(xml.raw(declaration.localName)) !== "user-field-decl" || await small(xml.namespace(declaration)) !== "urn:oasis:names:tc:opendocument:xmlns:text:1.0") continue;
      let name, stringValue, numericValue, type = "";
      for await (const attribute of xml.attributes(declaration)) {
        const namespace = await small(xml.namespace(attribute)), localName = await small(xml.raw(attribute.localName));
        if (namespace === "urn:oasis:names:tc:opendocument:xmlns:text:1.0" && localName === "name") name = attribute;
        if (namespace !== "urn:oasis:names:tc:opendocument:xmlns:office:1.0") continue;
        if (localName === "value-type") type = await small(xml.text(attribute));
        if (localName === "string-value") stringValue = attribute;
        if (localName === "value") numericValue = attribute;
      }
      const value = type === "string" ? stringValue : type === "float" ? numericValue : undefined;
      if (!name || !value) continue;
      await values.set(await retain(xml.text(name)), await retain(xml.text(value)));
      if (!variables) {await append("<w:docVars>"); variables = true;}
      await append('<w:docVar w:name="');
      await escaped(xml.text(name));
      await append('" w:val="');
      await escaped(xml.text(value));
      await append('"/>');
    }
    if (variables) await append("</w:docVars>");
    await append("</w:settings>");
    return await result.finish();
  } finally {await xml?.close();}
}
