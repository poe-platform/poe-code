import { IntegerTable, type PagedStorage } from "@poe-code/safe-fs/storage";
import { openRetainedXmlDocument, validateRetainedLocalName, type RetainedXml, type RetainedXmlDocument, type RetainedXmlNode, type XmlLexicalToken } from "@poe-code/office-xml";
import { yieldTurn } from "safe-bash-contracts/yield";
import type { RetainedSofficeContext } from "./retained-input.js";

const compatibility = "http://schemas.openxmlformats.org/markup-compatibility/2006";
// These vocabularies supply the text, inline pictures and extents we render.
// WPS text boxes are an additional capability only for editable ODT exports.
const supported = new Set([
  "http://schemas.openxmlformats.org/wordprocessingml/2006/main",
  "http://schemas.openxmlformats.org/drawingml/2006/main",
  "http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing",
  "http://schemas.openxmlformats.org/drawingml/2006/picture",
  "http://purl.oclc.org/ooxml/wordprocessingml/main",
  "http://purl.oclc.org/ooxml/drawingml/main",
  "http://purl.oclc.org/ooxml/drawingml/wordprocessingDrawing",
  "http://purl.oclc.org/ooxml/drawingml/picture"
]);

async function shortValue(source: AsyncIterable<Uint8Array>): Promise<string> {
  let result = "";
  const decoder = new TextDecoder();
  for await (const bytes of source) {
    if (result.length + bytes.length > 128) return "";
    result += decoder.decode(bytes, {stream: true});
  }
  return result + decoder.decode();
}

async function understands(document: RetainedXmlDocument, choice: RetainedXmlNode, storage: PagedStorage, signal: AbortSignal, textFrames: boolean | "editable"): Promise<boolean> {
  let requires: RetainedXmlNode | undefined;
  for await (const attribute of document.attributes(choice))
    if (await shortValue(document.raw(attribute.name)) === "Requires") requires = attribute;
  if (!requires) throw new Error("Invalid DOCX AlternateContent Requires");
  let count = 0, accepted = true, position = storage.allocate(0), size = 0;
  const prefix = async function* () {
    for (let offset = 0; offset < size; offset += 16384) {
      signal.throwIfAborted();
      yield new Uint8Array(await storage.read(position + offset, Math.min(16384, size - offset)));
    }
  };
  const finish = async () => {
    if (!size) return;
    await validateRetainedLocalName(prefix());
    const namespace = await document.resolveNamespace(choice, prefix);
    if (!namespace) throw new Error("Unbound DOCX AlternateContent Requires");
    const uri = await shortValue(namespace);
    let frame = false;
    if (textFrames && uri === "http://schemas.microsoft.com/office/word/2010/wordprocessingShape") {
      let content = false, extent = false, properties = false, unsupported = false;
      for await (const node of document.elements(choice)) {
        const name = await shortValue(document.raw(node.localName));
        content ||= name === "txbxContent"; extent ||= name === "extent"; properties ||= name === "bodyPr";
        unsupported ||= name === "align";
        if (name === "positionH" || name === "positionV") for await (const attr of document.attributes(node))
          if (await shortValue(document.raw(attr.localName)) === "relativeFrom" && await shortValue(document.text(attr)) !== "page") unsupported = true;
      }
      frame = textFrames === "editable" || content && extent && properties && !unsupported;
    }
    accepted = (supported.has(uri) || frame) && accepted;
    count++; position = storage.allocate(0); size = 0;
  };
  // Requires can contain arbitrarily long prefixes. Keep them in caller storage,
  // and resolve decoded names in the Choice's own namespace scope.
  for await (const bytes of document.text(requires)) {
    await yieldTurn(signal);
    let first = 0;
    for (let index = 0; index <= bytes.length; index++) {
      const byte = bytes[index];
      if (index < bytes.length && byte !== 32 && byte !== 9 && byte !== 10 && byte !== 13) continue;
      if (index > first) { await storage.append(bytes.subarray(first, index)); size += index - first; }
      if (index < bytes.length) await finish();
      first = index + 1;
    }
  }
  await finish();
  if (!count) throw new Error("Invalid DOCX AlternateContent Requires");
  return accepted;
}

/** Remove discarded subtrees before indexing, including raw image attributes. */
export async function* docxCompatibilityTokens(xml: RetainedXml, storage: PagedStorage, context: RetainedSofficeContext, textFrames: boolean | "editable" = false): AsyncGenerator<XmlLexicalToken> {
  let alternatives = false, work = 0;
  const checkpoint = async () => {
    context.signal.throwIfAborted();
    if (++work % 256 === 0) await yieldTurn(context.signal);
  };
  for await (const token of xml.tokens()) {
    await checkpoint();
    if (token.kind !== "start-name" || token.range.length < 16) continue;
    const length = Math.min(17, token.range.length);
    const tail = await shortValue(xml.read({start: token.range.start + token.range.length - length, length}));
    if (tail === "AlternateContent" || tail === ":AlternateContent") { alternatives = true; break; }
  }
  if (!alternatives) { yield* xml.tokens(); return; }
  const document = await openRetainedXmlDocument(xml.read({start: 0, length: xml.byteLength}), {
    signal: context.signal, workingStorage: {fs: context.fs, directory: context.cwd}
  });
  const discarded = new IntegerTable(storage);
  let failed = true;
  try {
    for await (const node of document.elements(document.root)) {
      await checkpoint();
      if (await shortValue(document.raw(node.localName)) !== "AlternateContent" || await shortValue(document.namespace(node)) !== compatibility) continue;
      let selected = false, fallback = false, choices = 0;
      for await (const branch of document.children(node)) {
        await checkpoint();
        if (branch.kind !== "element") continue;
        const name = await shortValue(document.raw(branch.localName));
        if (await shortValue(document.namespace(branch)) !== compatibility || name !== "Choice" && name !== "Fallback" || fallback)
          throw new Error("Invalid DOCX AlternateContent branch");
        let keep: boolean;
        if (name === "Choice") {
          choices++;
          keep = await understands(document, branch, storage, context.signal, textFrames) && !selected;
        } else { fallback = true; keep = !selected; }
        if (keep) selected = true;
        else await discarded.set(BigInt(branch.name.start), 1n);
      }
      if (!choices) throw new Error("Invalid DOCX AlternateContent: missing Choice");
    }
    let depth = 0;
    for await (const token of xml.tokens()) {
      await checkpoint();
      if (token.kind === "start-name" && (depth || await discarded.get(BigInt(token.range.start)))) depth++;
      if (!depth) yield token;
      else if (token.kind === "end-name" || token.kind === "start-end" && token.empty) depth--;
    }
    failed = false;
  } finally { await document.close().catch(error => { if (!failed) throw error; }); }
}
