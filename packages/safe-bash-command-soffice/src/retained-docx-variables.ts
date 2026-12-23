import type {PagedStorage} from "@poe-code/safe-fs/storage";
import type {XmlRange} from "@poe-code/office-xml";
import {escapeHtmlText} from "./html-escape.js";
import type {OfficeXml} from "./retained-office-xml.js";
import {RetainedSpans} from "./retained-spans.js";

/** Retain ODF user declarations independently of any fields in the document body. */
export async function retainDocxVariables(settings: OfficeXml, storage: PagedStorage, signal: AbortSignal) {
  const declarations = new RetainedSpans(storage, signal), encoder = new TextEncoder();
  const append = async (text: string) => {
    const bytes = encoder.encode(text);
    for (let at = 0; at < bytes.length; at += 16384) {
      signal.throwIfAborted();
      const chunk = bytes.subarray(at, at + 16384);
      await declarations.add({position: await storage.append(chunk), size: chunk.length});
    }
  };
  const escaped = async (range: XmlRange) => {
    // The XML value decoder consumes a leading UTF-8 BOM even inside attributes.
    // Here U+FEFF belongs to the authored variable name/value, not the document encoding.
    if (range.length >= 3) for await (const bytes of settings.xml.read({start: range.start, length: 3}))
      if (bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf) await append("&#65279;");
    const decoder = new TextDecoder("utf-8", {ignoreBOM: true});
    const escape = (value: string) => escapeHtmlText(value).replaceAll("\r", "&#13;").replaceAll("\n", "&#10;").replaceAll("\t", "&#9;");
    for await (const bytes of settings.xml.value(range, true)) await append(escape(decoder.decode(bytes, {stream: true})));
    await append(escape(decoder.decode()));
  };
  for await (const variables of settings.elements(0, settings.count, ["docVars"]))
    for await (const variable of settings.elements(variables.open + 1, variables.end, ["docVar"], true)) {
      const name = await settings.attribute(variable, "name"), value = await settings.attribute(variable, "val");
      if (!name || !value) continue;
      await append('<text:user-field-decl office:value-type="string" text:name="');
      await escaped(name);
      await append('" office:string-value="');
      await escaped(value);
      await append('"/>');
    }
  return declarations.finish();
}
