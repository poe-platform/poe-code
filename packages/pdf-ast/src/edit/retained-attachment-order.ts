import type { PdfCosNode, PdfCosString } from "../ast.js";
import type { PdfMutableObjectStore } from "../cos/mutable-object-store.js";
import type { PdfIndexStorage } from "../cos/object-index.js";
import { PdfTextRecordOrder } from "../extract/text-record-order.js";

/** Sort identities on caller backing, borrowing at most two keys at a time.
 * PDF name trees compare unsigned string bytes, including any Unicode BOM.
 * Malformed compatibility arrays retain their original token order. */
export async function orderRetainedAttachmentNames(objects: PdfMutableObjectStore, storage: PdfIndexStorage, signal: AbortSignal,
  key: (value: PdfCosNode) => PdfCosString | undefined | Promise<PdfCosString | undefined>): Promise<PdfTextRecordOrder> {
  let sortable = true;
  async function* identities() {
    for await (const object of objects.objects()) {
      if (!await key(object.value)) sortable = false;
      yield object.objectNumber;
    }
  }
  return PdfTextRecordOrder.create(identities(), async (left, right) => {
    if (!sortable) return left - right;
    const a = (await key((await objects.get(left))!.value))!.bytes;
    const b = (await key((await objects.get(right))!.value))!.bytes;
    for (let i = 0; i < Math.min(a.length, b.length); i++) {
      if (a[i] !== b[i]) return a[i]! - b[i]!;
      if (i && i % 16384 === 0) { await new Promise<void>(resolve => setTimeout(resolve, 0)); signal.throwIfAborted(); }
    }
    return a.length - b.length;
  }, storage, { signal });
}
