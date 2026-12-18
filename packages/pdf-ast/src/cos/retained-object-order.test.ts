import {expect, it, vi} from "vitest";
import {createMemoryFuseFileSystem} from "@poe-code/safe-fs";
import {writeFuseFile, readFuseDirectory} from "@poe-code/safe-fs/runtime-core";
import {cosNumber, cosRef} from "../ast.js";
import {PdfFileSource} from "../source.js";
import {PdfRetainedDocument} from "../retained-document.js";
import {serializeCosDocument} from "./writer.js";
import {retainedObjectOrder} from "./retained-object-order.js";

it("keeps physical object order without timer-delaying short cached traversals", async () => {
  const fs = createMemoryFuseFileSystem(), storage = {fs, directory: "/"};
  const objects = Array.from({length: 64}, (_, i) => ({objectNumber: 64 - i, generationNumber: 0, value: cosNumber(i)}));
  await writeFuseFile(fs, "/input", serializeCosDocument({objects, rootRef: cosRef(64)}));
  const source = await PdfFileSource.open(fs, "/input"), document = await PdfRetainedDocument.open(source, storage);
  const clock = vi.spyOn(performance, "now").mockReturnValue(0), timer = vi.spyOn(globalThis, "setTimeout");
  try {
    const numbers = []; for await (const number of retainedObjectOrder(document, source, storage, new AbortController().signal)) numbers.push(number);
    // The ordinary writer emits identities in ascending order.
    expect(numbers).toEqual(Array.from({length: 64}, (_, i) => i + 1));
    expect(timer).not.toHaveBeenCalled();
  } finally {timer.mockRestore(); clock.mockRestore(); await document.close(); await source.close();}
  expect(await readFuseDirectory(fs, "/")).toHaveLength(1);
});
