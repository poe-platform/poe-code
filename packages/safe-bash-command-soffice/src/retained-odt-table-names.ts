import { IntegerTable, type PagedStorage } from "@poe-code/safe-fs/storage";
import { openRetainedXmlDocument, type RetainedXml } from "@poe-code/office-xml";
import { yieldTurn } from "safe-bash-contracts/yield";
import type { RetainedSofficeContext } from "./retained-input.js";

export const odtTableNames = ["", "table:table", "table:table-row", "table:table-cell"];

/** Resolve table names by source position, retaining namespace scope in paged storage. */
export async function retainOdtTableNames(xml: RetainedXml, storage: PagedStorage, context: RetainedSofficeContext) {
  const small = async (source: AsyncIterable<Uint8Array>) => {
    let value = "";
    for await (const bytes of source) {
      if (value.length + bytes.length > 64) return "";
      value += new TextDecoder().decode(bytes);
    }
    return value;
  };
  let declared = false, work = 0;
  for await (const token of xml.tokens()) {
    if (++work % 256 === 0) await yieldTurn(context.signal);
    if (token.kind !== "attribute-name") continue;
    const prefix = await small(xml.read({start: token.range.start, length: Math.min(6, token.range.length)}));
    if (prefix === "xmlns" || prefix === "xmlns:") { declared = true; break; }
  }
  // Keep the existing permissive route for legacy fragments without declarations.
  if (!declared) return undefined;
  const document = await openRetainedXmlDocument(xml.read({start: 0, length: xml.byteLength}), {
    signal: context.signal, workingStorage: {fs: context.fs, directory: context.cwd}
  });
  const names = new IntegerTable(storage);
  let failed = true;
  try {
    for await (const node of document.elements(document.root)) {
      if (++work % 256 === 0) await yieldTurn(context.signal);
      const name = await small(document.raw(node.localName));
      const kind = odtTableNames.indexOf(`table:${name}`);
      if (kind < 1) continue;
      const namespace = await small(document.namespace(node));
      await names.set(BigInt(node.name.start), namespace === "urn:oasis:names:tc:opendocument:xmlns:table:1.0" ? BigInt(kind) : 0n);
    }
    failed = false;
  } finally { await document.close().catch(error => { if (!failed) throw error; }); }
  // Closing names use the resolved opening scope, including local declarations.
  const scopes = new IntegerTable(storage);
  let depth = 0;
  for await (const token of xml.tokens()) {
    if (++work % 256 === 0) await yieldTurn(context.signal);
    if (token.kind === "start-name") await scopes.set(BigInt(depth++), await names.get(BigInt(token.range.start)) ?? BigInt(odtTableNames.length));
    else if (token.kind === "end-name") {
      const kind = await scopes.get(BigInt(--depth));
      if (kind !== undefined && kind < BigInt(odtTableNames.length)) await names.set(BigInt(token.range.start), kind);
    } else if (token.kind === "start-end" && token.empty) depth--;
  }
  return names;
}
