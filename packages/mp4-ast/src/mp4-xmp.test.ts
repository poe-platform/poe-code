import assert from "node:assert/strict";
import { test } from "node:test";
import { makeBox, MediaBudgetTracker, probeMp4, probeMp4MetadataSource } from "./index.js";

test("MOV XMP export is opt-in and preserves the complete XML payload", async () => {
  const xml = '<x:xmpmeta xmlns:x="adobe:ns:meta/">Studio</x:xmpmeta>';
  const bytes = makeBox("moov", makeBox("udta", makeBox("XMP_", new TextEncoder().encode(xml))));
  const source = { size: bytes.length, async read(offset: number, length: number) { return bytes.subarray(offset, offset + length); } };
  for (const exportXmp of [undefined, false, true]) {
    assert.equal(probeMp4(bytes, { exportXmp }).format.tags?.xmp, exportXmp ? xml : undefined);
    const metadata = await probeMp4MetadataSource(source, 0, { exportXmp });
    const xmp = metadata.tags.xmp;
    if (!exportXmp) assert.equal(xmp, undefined);
    else {
      assert.ok(xmp && typeof xmp !== "string");
      let text = "";
      for await (const chunk of xmp.chunks()) text += chunk;
      assert.equal(text, xml);
    }
  }
});

test("MOV XMP retains a source span and releases bounded memory on cancellation", async () => {
  const xml = '<x:xmpmeta xmlns:x="adobe:ns:meta/">' + "é😀".repeat(20000) + "</x:xmpmeta>";
  const bytes = makeBox("moov", makeBox("udta", makeBox("XMP_", new TextEncoder().encode(xml))));
  const budget = new MediaBudgetTracker({ maxMemoryBytes: 32768 });
  const controller = new AbortController();
  let payloadReads = 0;
  const source = { size: bytes.length, async read(offset: number, length: number) {
    assert.ok(length <= 16384);
    if (offset >= 24) payloadReads++;
    return bytes.subarray(offset, offset + Math.min(length, 997));
  } };
  const metadata = await probeMp4MetadataSource(source, 0, { exportXmp: true, budget, signal: controller.signal });
  assert.equal(payloadReads, 0);
  const xmp = metadata.tags.xmp;
  assert.ok(xmp && typeof xmp !== "string");
  let text = "";
  for await (const chunk of xmp.chunks()) text += chunk;
  assert.equal(text, xml);
  assert.equal(budget.getStats().currentMemoryBytes, 0);
  const iterator = (async function* () { yield* xmp.chunks(); })();
  assert.equal((await iterator.next()).done, false);
  controller.abort(new Error("cancel XMP"));
  await assert.rejects(iterator.next(), /cancel XMP/);
  assert.equal(budget.getStats().currentMemoryBytes, 0);
});
