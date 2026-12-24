import { expect, it } from "vitest";
import { Volume } from "memfs";
import { Document, createDocumentArchive, writeDocumentArchive } from "./index.js";
import { paragraph, textContext, textFixture } from "../tests/fixtures/text.js";
import { assertPackageLinks, assertWordReferences, readPackage } from "../tests/assertions.js";

// Recorded python-docx 1.2.0: Document() -> []; add_paragraph("Hello") or
// add_heading("Hello") -> ["Hello"], including after saving and reopening.
it.each(["add_paragraph", "add_heading"] as const)(
  "matches python-docx's empty default before and after %s and publication",
  async operation => {
    const document = await Document();
    const volume = Volume.fromJSON({ "/saved": "" });
    for (const expected of [[], ["Hello"]]) {
      if (expected.length) document[operation]("Hello");
      expect(document.paragraphs.map(p => p.text)).toEqual(expected);
      expect([...document.iter_inner_content()]).toHaveLength(expected.length);
      expect(document.sections.length).toBe(1);
      volume.writeFileSync("/saved", "");
      await document.save({ async write(bytes) { volume.appendFileSync("/saved", bytes); } });
      const bytes = new Uint8Array(volume.readFileSync("/saved") as Buffer);
      const parts = readPackage(bytes);
      assertPackageLinks(parts);
      assertWordReferences(parts);
      const reopened = await Document(bytes);
      expect(reopened.paragraphs.map(p => p.text)).toEqual(expected);
      expect(reopened.sections.length).toBe(1);
      if (operation === "add_heading" && expected.length)
        expect(reopened.paragraphs[0]!.style!.name).toBe("Heading 1");
    }
  }
);

it.each(["input", "template"] as const)("preserves explicit blank paragraphs in supplied %s", async route => {
  const bytes = await textFixture("<w:p/>" + paragraph("Retained") + "<w:p/>");
  const document = route === "input"
    ? await Document(bytes, textContext)
    : await Document(undefined, { ...textContext, template: bytes });
  document.add_paragraph("Hello");
  const expected = ["", "Retained", "", "Hello"];
  expect(document.paragraphs.map(p => p.text)).toEqual(expected);
  const volume = Volume.fromJSON({ "/saved": "" });
  await document.save({ async write(chunk) { volume.appendFileSync("/saved", chunk); } });
  const reopened = await Document(new Uint8Array(volume.readFileSync("/saved") as Buffer));
  expect(reopened.paragraphs.map(p => p.text)).toEqual(expected);
});

it("retains the lower-level empty creation contract when its archive is opened", async () => {
  const archive = await createDocumentArchive({}, textContext);
  const volume = Volume.fromJSON({ "/saved": "" });
  await writeDocumentArchive(archive, {
    async write(bytes) { volume.appendFileSync("/saved", bytes); }
  }, { order: "name", compression: "store" }, textContext);
  const document = await Document(new Uint8Array(volume.readFileSync("/saved") as Buffer));
  expect(document.paragraphs.map(p => p.text)).toEqual([""]);
});
