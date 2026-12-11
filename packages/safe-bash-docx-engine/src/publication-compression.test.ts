import { expect, it, onTestFinished } from "vitest";
import { createMemoryFuseFileSystem, readFuseFile } from "@poe-code/safe-fs/core";
import { createDocument } from "./create.js";
import { readDocumentArchive } from "./admission.js";
import { extractDocumentArchive } from "./extract.js";
import { packDocumentArchive } from "./pack.js";

it("honors explicit creation and packing compression without changing member bytes", async () => {
  const filesystem = createMemoryFuseFileSystem();
  onTestFinished(() => filesystem.destroy());
  const context = { filesystem, signal: new AbortController().signal };
  const content = { version: 1 as const, blocks: [{ kind: "paragraph" as const, text: "Reviewed coastal observations. ".repeat(2000) }] };
  for (const compression of ["store", "deflate"] as const) {
    await createDocument({ content }, { output: `/${compression}.docx` }, {
      ...context, encoding: { order: "name", compression }
    });
  }
  const stored = await readFuseFile(filesystem, "/store.docx");
  const compressed = await readFuseFile(filesystem, "/deflate.docx");
  expect(compressed.length).toBeLessThan(stored.length / 5);
  expect(new DataView(stored.buffer, stored.byteOffset).getUint16(8, true)).toBe(0);
  const original = await readDocumentArchive(stored, context);
  expect((await readDocumentArchive(compressed, context)).members).toEqual(original.members);

  await extractDocumentArchive(compressed, { outputDir: "/tree", allowPartialOutput: true }, context);
  const inventory = JSON.parse(new TextDecoder().decode(await readFuseFile(filesystem, "/tree/manifest.json")));
  for (const compression of [undefined, "store", "deflate"] as const) {
    const packing = { ...context, inventoryDirectory: "/tree",
      ...(compression === undefined ? {} : { encoding: { order: "name" as const, compression } }) };
    await packDocumentArchive(inventory, { output: `/packed-${compression}.docx` }, packing);
    const output = await readFuseFile(filesystem, `/packed-${compression}.docx`);
    expect((await readDocumentArchive(output, context)).members).toEqual(original.members);
    if (compression === "store") expect(output.length).toBe(stored.length);
    else expect(output.length).toBeLessThan(stored.length / 5);
  }
});
