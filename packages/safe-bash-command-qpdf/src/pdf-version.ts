import { PdfMutableObjectStore, PdfRetainedDocument, cosDict, cosName, cosNumber, dictDelete, dictGet, dictSet, retainedCosObjects, type PdfCosDict, type PdfIndexStorage } from "@poe-code/pdf-ast";

export function comparePdfVersions(left: string, right: string): number {
  const a = left.split("."), b = right.split(".");
  for (let i = 0; i < 3; i++) {
    const difference = Number(a[i] ?? 0) - Number(b[i] ?? 0);
    if (difference) return difference;
  }
  return 0;
}

export function outputPdfVersion(input: string, adobe: PdfCosDict | undefined, minimum: string | undefined, forced: string | undefined): string {
  if (forced) return forced;
  const base = adobe && dictGet(adobe, "BaseVersion"), level = adobe && dictGet(adobe, "ExtensionLevel");
  if (base?.kind === "name" && base.decoded === input && level?.kind === "number" && level.value > 0) input += `.${level.value}`;
  return minimum && comparePdfVersions(minimum, input) > 0 ? minimum : input;
}

export function setPdfExtension(catalog: PdfCosDict, extensions: PdfCosDict | undefined, version: string): void {
  const level = Number(version.split(".")[2] ?? 0);
  extensions ??= cosDict({});
  if (level) dictSet(extensions, "ADBE", cosDict({ BaseVersion: cosName(version.slice(0, 3)), ExtensionLevel: cosNumber(level) }));
  else dictDelete(extensions, "ADBE");
  if (extensions.entries.length) dictSet(catalog, "Extensions", extensions);
  else dictDelete(catalog, "Extensions");
}

/** Stage the catalog edit on caller storage without collecting PDF payloads. */
export async function setRetainedPdfVersion(source: PdfRetainedDocument, storage: PdfIndexStorage, version: string, signal: AbortSignal) {
  const store = new PdfMutableObjectStore(storage, { signal });
  let document: PdfRetainedDocument | undefined;
  async function close() {
    try { await document?.close(); } finally { await store.close(); }
  }
  try {
    for await (const object of retainedCosObjects(source, storage, { signal })) {
      if (object.objectNumber === source.crossReference.rootRef.objectNumber && object.value.kind === "dict") {
        const extensions = (await source.lookup(dictGet(object.value, "Extensions")))?.value;
        setPdfExtension(object.value, extensions?.kind === "dict" ? extensions : undefined, version);
        dictDelete(object.value, "Version");
      }
      await store.set(object);
    }
    document = await PdfRetainedDocument.openStore(store, storage, { ...source.crossReference, version: version.slice(0, 3), signal });
    return { document, close };
  } catch (error) { await close().catch(() => {}); throw error; }
}
