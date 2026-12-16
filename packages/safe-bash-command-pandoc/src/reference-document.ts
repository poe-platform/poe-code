import {createZipCodec, type ZipLimits} from "@poe-code/office-package/zip";
import {createCompressionCodec} from "@poe-code/compression";
import {DocumentBudget, DocumentXmlEditor} from "safe-bash-docx-engine/pandoc-adapter";
import {PandocError} from "./errors.js";
import type {AdapterContext} from "./types.js";

/** Reference files supply formatting; generated content and relationships stay owned by the writer. */
export async function applyReferenceDocument(bytes: Uint8Array, reference: Uint8Array, format: string, context: AdapterContext): Promise<Uint8Array> {
  const signal = context.signal ?? new AbortController().signal;
  const limits: ZipLimits = {maxArchiveBytes: Math.max(context.limits.compressedBytes, context.limits.outputBytes), maxEntryBytes: context.limits.binaryBytes, maxTotalBytes: context.limits.expandedBytes, maxMembers: context.limits.parts, maxPathBytes: context.limits.text, maxDepth: context.limits.depth, maxPaxBytes: context.limits.binaryBytes, maxTextBytes: context.limits.text, chunkSize: 4096};
  const codec = createZipCodec({compression: createCompressionCodec(), yieldTurn: () => context.cooperate(), fail: message => {throw new PandocError(message.includes("limit") ? "E_LIMIT" : "E_PARSE", "convert", message, format);}}, {rejectDuplicateNames: true, validatePayloads: true});
  const source = await codec.readZipArchive(reference, {...limits, maxArchiveBytes: context.limits.compressedBytes}, signal);
  const output = await codec.readZipArchive(bytes, limits, signal);
  const entries = [...output.entries];
  context.charge("parts", source.entries.length + entries.length);
  const budget = new DocumentBudget({xmlPartBytes: context.limits.binaryBytes, xmlNodes: context.limits.xmlNodes, xmlDepth: context.limits.xmlDepth, retainedBytes: context.limits.retainedBytes, work: context.limits.work}, signal);
  const decode = async (entry: typeof source.entries[number]) => {
    const chunks: Uint8Array[] = []; let length = 0;
    for await (const chunk of codec.decodeZipEntry(entry, limits, signal)) {context.charge("expandedBytes", chunk.length); context.charge("retainedBytes", chunk.length * 2); chunks.push(chunk); length += chunk.length;}
    const result = new Uint8Array(length); let offset = 0;
    for (const chunk of chunks) {result.set(chunk, offset); offset += chunk.length;}
    return result;
  };
  const replace = async (name: string, data: Uint8Array) => {
    const index = output.entries.findIndex(entry => entry.name === name);
    if (index < 0) throw new PandocError("E_PARSE", "convert", `Missing output part: ${name}`, format);
    entries[index] = await codec.makeZipEntry(name, data, {modified: new Date("1980-01-01T00:00:00Z"), mode: 0o100644, directory: false, symlink: false, compression: "store"}, limits, signal);
  };
  try {
    const stylesPath = format === "docx" ? "word/styles.xml" : "styles.xml";
    const styles = source.entries.find(entry => entry.name === stylesPath);
    if (!styles || styles.directory || styles.symlink) throw new PandocError("E_PARSE", "convert", "Reference document has no styles", format);
    const styleBytes = await decode(styles);
    const styleXml = new DocumentXmlEditor(styleBytes, {}, undefined, budget);
    const namespace = format === "docx" ? "http://schemas.openxmlformats.org/wordprocessingml/2006/main" : "urn:oasis:names:tc:opendocument:xmlns:office:1.0";
    if (styleXml.root.namespace !== namespace || styleXml.root.localName !== (format === "docx" ? "styles" : "document-styles")) throw new PandocError("E_PARSE", "convert", "Invalid reference styles", format);
    await replace(stylesPath, styleBytes);
    if (format === "docx") {
      const sourcePart = source.entries.find(entry => entry.name === "word/document.xml"), outputPart = output.entries.find(entry => entry.name === "word/document.xml");
      if (!sourcePart || !outputPart) throw new PandocError("E_PARSE", "convert", "Missing reference document body", format);
      const original = new DocumentXmlEditor(await decode(sourcePart), {}, undefined, budget), generated = new DocumentXmlEditor(await decode(outputPart), {}, undefined, budget);
      const section = (xml: DocumentXmlEditor) => xml.root.children.find(node => node.localName === "body" && node.namespace === namespace)?.children.find(node => node.localName === "sectPr" && node.namespace === namespace);
      const from = section(original), to = section(generated);
      for (const name of ["pgSz", "pgMar", "cols", "docGrid"]) {
        await context.cooperate();
        const originalProperty = from?.children.find(node => node.localName === name && node.namespace === namespace), generatedProperty = to?.children.find(node => node.localName === name && node.namespace === namespace);
        if (originalProperty && generatedProperty) for (const attribute of originalProperty.attributes) generated.setAttribute(generatedProperty, {namespace: attribute.namespace, localName: attribute.localName}, attribute.value);
      }
      await replace("word/document.xml", generated.serialize());
    }
    context.charge("retainedBytes", budget.usage.retainedBytes); context.charge("work", budget.usage.work); context.charge("xmlNodes", budget.usage.xmlNodes);
    return await codec.writeZipArchive({...output, entries}, {...limits, maxArchiveBytes: context.limits.outputBytes}, signal);
  } catch (error) {
    if (error instanceof PandocError) throw error;
    if (signal.aborted) throw signal.reason;
    throw new PandocError((error as {code?: string}).code === "limit-exceeded" ? "E_LIMIT" : "E_PARSE", "convert", error instanceof Error ? error.message : "Invalid reference document", format);
  }
}
