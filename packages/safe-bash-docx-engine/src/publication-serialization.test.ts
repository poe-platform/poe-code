import { expect, it, vi } from "vitest";
import { createDocumentArchive } from "./create.js";
import { DocumentBudget } from "./budget.js";
import { publishDocumentArchive, type PublicationContext } from "./publication.js";

const encoded = vi.hoisted(() => ({ bytes: undefined as Uint8Array | undefined }));
vi.mock("@poe-code/office-package", async importOriginal => {
  const original = await importOriginal<typeof import("@poe-code/office-package")>();
  return { ...original, createZipCodec: (...args: Parameters<typeof original.createZipCodec>) => {
    const codec = original.createZipCodec(...args);
    return { ...codec, async writeZipArchive(...input: Parameters<typeof codec.writeZipArchive>) {
      const bytes = await codec.writeZipArchive(...input);
      encoded.bytes = bytes;
      return bytes;
    } };
  } };
});

const context: PublicationContext = {
  signal: new AbortController().signal,
  encoding: { order: "input", compression: "store" },
  limits: { chunkSize: 512 }
};

it("publishes the privately serialized ZIP without collecting another container", async () => {
  const archive = await createDocumentArchive({}, context);
  let output: Uint8Array | undefined;
  await publishDocumentArchive(archive, { output: "-" }, {
    ...context, stdout: { async write(bytes) { output = bytes; } }
  });
  expect(output).toBe(encoded.bytes);
  expect(output!.buffer).toBeInstanceOf(ArrayBuffer);
});

it("keeps staged chunks independent of the private ZIP", async () => {
  const archive = await createDocumentArchive({}, context), chunks: Uint8Array[] = [];
  let original: Uint8Array | undefined;
  const commit = vi.fn(async () => {}), abort = vi.fn(async () => {});
  await publishDocumentArchive(archive, { output: "-" }, {
    ...context, stdout: { async stage() {
      original = new Uint8Array(encoded.bytes!);
      return { async write(bytes) {
        expect(bytes.buffer).not.toBe(encoded.bytes!.buffer);
        chunks.push(new Uint8Array(bytes));
        new Uint8Array(bytes.buffer).fill(0);
      }, commit, abort };
    } }
  });
  expect(new Uint8Array(Buffer.concat(chunks))).toEqual(original);
  expect(encoded.bytes).toEqual(original);
  expect(commit).toHaveBeenCalledOnce();
  expect(abort).not.toHaveBeenCalled();
});

it.each(["none", "during-reservation", "queued-after-serialization"])("preserves staging budget failure precedence over cancellation=%s", async abort => {
  const archive = await createDocumentArchive({}, context), controller = new AbortController();
  const budget = new DocumentBudget({}, controller.signal), charge = DocumentBudget.prototype.charge;
  const failure = new Error("staging reservation rejected"), write = vi.fn(async () => {});
  let serialized = false;
  vi.spyOn(DocumentBudget.prototype, "charge").mockImplementation(function (this: DocumentBudget, name, amount) {
    if (serialized && name === "retainedBytes") {
      if (abort === "during-reservation") controller.abort();
      throw failure;
    }
    if (name === "serializedOutput") {
      serialized = true;
      if (abort === "queued-after-serialization") queueMicrotask(() => controller.abort());
    }
    return charge.call(this, name, amount);
  });
  try {
    await expect(publishDocumentArchive(archive, { output: "-" }, {
      ...context, signal: controller.signal, budget, stdout: { write }
    })).rejects.toBe(failure);
    expect(write).not.toHaveBeenCalled();
  } finally { vi.restoreAllMocks(); }
});
