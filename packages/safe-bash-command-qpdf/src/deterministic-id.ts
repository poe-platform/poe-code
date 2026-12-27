import { cosArray, cosHexString, editRetainedDocument, saveRetainedDocumentChunks, type PdfDocument, type PdfIndexStorage, type PdfRetainedDocument, type SaveRetainedDocumentOptions } from "@poe-code/pdf-ast";
import { md5 } from "safe-bash-checksum-engine/md5";

// Hash the actual rewrite with IDs omitted, so prior revision IDs and output
// filenames cannot feed back into the next ID. Preserve an existing first ID.
export function* saveDeterministicDocumentSteps(document: PdfDocument, options: Parameters<PdfDocument["saveSteps"]>[0]) {
  const first = document.cos.resolve(document.cos.idArray?.items[0]);
  document.cos.idArray = undefined;
  const bytes = yield* document.saveSteps(options);
  const hash = md5.create();
  try {
    for (let offset = 0; offset < bytes.length; offset += 65536) {
      yield;
      hash.update(bytes.subarray(offset, offset + 65536));
    }
    const id = cosHexString(hash.digest());
    document.cos.idArray = cosArray([first?.kind === "string" ? first : id, id]);
  } finally { hash.destroy(); }
  return yield* document.saveSteps(options);
}

// The caller applies rotations before this two-pass save. Both traversals use
// caller-backed storage and bounded chunks, including the hashing pass.
export async function* saveDeterministicRetainedDocumentChunks(document: PdfRetainedDocument, storage: PdfIndexStorage, options: SaveRetainedDocumentOptions) {
  const hash = md5.create();
  let id: Uint8Array;
  try {
    for await (const bytes of saveRetainedDocumentChunks(document, storage, { ...options, omitId: true })) hash.update(bytes);
    id = hash.digest();
  } finally { hash.destroy(); }
  const first = (await document.lookup(document.crossReference.idArray?.items[0]))?.value;
  const edited = await editRetainedDocument(document, storage, {
    ...(options.signal ? { signal: options.signal } : {}),
    infoUpdates: [
      { kind: "id", index: 0, bytes: first?.kind === "string" ? first.bytes : id },
      { kind: "id", index: 1, bytes: id }
    ]
  });
  let failed = false;
  try { yield* saveRetainedDocumentChunks(edited.document, storage, { ...options, omitId: false }); }
  catch (error) { failed = true; throw error; }
  finally { await edited.close().catch(error => { if (!failed) throw error; }); }
}
