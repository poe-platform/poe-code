import type {IntegerTable, PagedStorage} from "@poe-code/safe-fs/storage";
import {escapeHtmlText} from "./html-escape.js";
import type {SpanMap} from "./retained-office-xml.js";
import {retainLower} from "./retained-lower.js";
import {RetainedSpans} from "./retained-spans.js";
import type {SofficeSnapshot} from "./retained-input.js";

/** Keep unused declarations and link used ones with the field's original spelling. */
export async function retainDocxVariables(variables: {values: IntegerTable; count: number}, storage: PagedStorage, signal: AbortSignal, names: SpanMap) {
  const declarations = new RetainedSpans(storage, signal), encoder = new TextEncoder();
  const append = async (text: string) => {
    const bytes = encoder.encode(text);
    for (let at = 0; at < bytes.length; at += 16384) {
      signal.throwIfAborted();
      const chunk = bytes.subarray(at, at + 16384);
      await declarations.add({position: await storage.append(chunk), size: chunk.length});
    }
  };
  async function* read(span: SofficeSnapshot) {
    for (let offset = 0; offset < span.size; offset += 16384) {
      signal.throwIfAborted();
      yield new Uint8Array(await storage.read(span.position + offset, Math.min(16384, span.size - offset)));
    }
  }
  const escaped = async (span: SofficeSnapshot) => {
    const decoder = new TextDecoder("utf-8", {ignoreBOM: true});
    const escape = (value: string) => escapeHtmlText(value).replaceAll("\r", "&#13;").replaceAll("\n", "&#10;").replaceAll("\t", "&#9;");
    for await (const bytes of read(span)) await append(escape(decoder.decode(bytes, {stream: true})));
    await append(escape(decoder.decode()));
  };
  for (let index = 0; index < variables.count; index++) {
    const name = {position: Number(await variables.values.get(BigInt(index * 4))), size: Number(await variables.values.get(BigInt(index * 4 + 1)))};
    const value = {position: Number(await variables.values.get(BigInt(index * 4 + 2))), size: Number(await variables.values.get(BigInt(index * 4 + 3)))};
    const key = await retainLower(storage, read(name), signal);
    await append('<text:user-field-decl office:value-type="string" text:name="');
    await escaped(await names.get(key) ?? name);
    await append('" office:string-value="');
    await escaped(value);
    await append('"/>');
  }
  return declarations.finish();
}
