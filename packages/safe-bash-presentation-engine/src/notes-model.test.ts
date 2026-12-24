import { expect, it } from "vitest";
import { Presentation } from "./presentation-model.js";
import { createPresentation } from "./creation.js";
import { mutateNotes, readNotes } from "./notes.js";
import { child, required } from "./masters.js";
import { parseXmlPart } from "./xml.js";
import { inspectZip } from "../tests/zip-reader.js";
import { storedArchive } from "../tests/fixtures/archive.js";
import { parseRelationships } from "./relationships.js";
import { resourceContext } from "./resource-limits.js";

const context = resourceContext({});

const selection = {
  kind: "slide" as const,
  position: { coordinateSystem: "one-based" as const, value: 1 }
};
// Recorded python-pptx 1.0.2 behavior: blank slide, lazy notes access,
// notes_text_frame.text = "Speaker audit", save and reopen.
const reference = { absent: false, created: true, empty: "", saved: "Speaker audit" };

it.each(["transitional", "strict"] as const)(
  "matches lazy notes access and save/reopen (%s)",
  async (dialect) => {
    const source = await createPresentation({ slides: [{}, {}], dialect }, context);
    const deck = await Presentation(source);
    const before = deck.part.package.parts.map((part) => [part.partname, part.blob]);
    const slide = deck.slides[0]!;
    expect(slide.has_notes_slide).toBe(reference.absent);
    expect(deck.part.package.parts.map((part) => [part.partname, part.blob])).toEqual(before);
    const notes = slide.notes_slide;
    expect(slide.has_notes_slide).toBe(reference.created);
    expect(slide.notes_slide).toBe(notes);
    expect(notes.notes_text_frame!.text).toBe(reference.empty);
    notes.notes_text_frame!.text = reference.saved;
    const other = deck.slides[1]!.notes_slide;
    other.notes_text_frame!.text = "Second slide";
    expect(
      deck.part.package.parts.filter((part) => part.content_type.endsWith("notesMaster+xml"))
    ).toHaveLength(1);
    const reopened = await Presentation(await deck.save());
    expect(reopened.slides[0]!.has_notes_slide).toBe(reference.created);
    expect(reopened.slides[0]!.notes_slide.notes_text_frame!.text).toBe(reference.saved);
    expect(reopened.slides[1]!.notes_slide.notes_text_frame!.text).toBe("Second slide");
  }
);

it("edits the existing speaker body while retaining other placeholders and live handles", async () => {
  const source = await createPresentation({ slides: [{}] }, context);
  const added = await mutateNotes(source, "add", { selection, text: "Existing" }, context);
  const deck = await Presentation(added.bytes);
  const slide = deck.slides[0]!;
  expect(slide.has_notes_slide).toBe(true);
  const notes = slide.notes_slide;
  const part = notes.part;
  const xml = parseXmlPart(part.blob);
  const tree = required(required(xml.root, "cSld"), "spTree");
  const retained = tree.children
    .filter((node) => child(node, "nvSpPr") && !xml.markup(node).includes('type="body"'))
    .map((node) => xml.markup(node, true));
  const frame = notes.notes_text_frame!;
  expect(frame.text).toBe("Existing");
  notes.notes_text_frame!.text = "Opening & context\nNext\vPause";
  expect(frame.text).toBe("Opening & context\nNext\vPause");
  const after = new TextDecoder().decode(part.blob);
  for (const markup of retained) expect(after).toContain(markup);
  expect((await readNotes(await deck.save(), {}, context))[0]!.text).toBe(frame.text);
});

it("returns null for a notes slide without a speaker body", async () => {
  const deck = await Presentation(await createPresentation({ slides: [{}] }, context));
  const notes = deck.slides[0]!.notes_slide;
  const xml = parseXmlPart(notes.part.blob);
  const tree = required(required(xml.root, "cSld"), "spTree");
  const at = tree.children.findIndex((node) => xml.markup(node).includes('type="body"'));
  const changed = xml.spliceChildren(tree, at, 1, []).bytes();
  const input = storedArchive(
    inspectZip(await deck.save()).map((part) => ({
      name: part.name,
      bytes: part.name === notes.part.partname.slice(1) ? changed : part.payload
    }))
  );
  const reopened = await Presentation(input);
  const existing = reopened.slides[0]!.notes_slide;
  const before = existing.part.blob;
  expect(existing.notes_text_frame).toBeNull();
  expect(existing.part.blob).toEqual(before);
});

it("rolls back failed lazy creation and bounds speaker text edits", async () => {
  const source = await createPresentation({ slides: [{}] }, context);
  const relationshipCount = inspectZip(source)
    .filter((part) => part.name.endsWith(".rels"))
    .reduce((count, part) => count + parseRelationships(part.payload).length, 0);
  const limited = await Presentation(source, {
    relationshipLimits: { maxRelationships: relationshipCount }
  });
  const before = limited.part.package.parts.map((part) => [part.partname, part.blob]);
  expect(() => limited.slides[0]!.notes_slide).toThrowError(
    expect.objectContaining({ code: "resource-limit" })
  );
  expect(limited.slides[0]!.has_notes_slide).toBe(false);
  expect(limited.part.package.parts.map((part) => [part.partname, part.blob])).toEqual(before);

  const bounded = await Presentation(source, { xmlLimits: { maxBytes: 10000 } });
  const notes = bounded.slides[0]!.notes_slide;
  const unchanged = notes.part.blob;
  expect(() => {
    notes.notes_text_frame!.text = "x".repeat(10000);
  }).toThrowError(expect.objectContaining({ code: "resource-limit" }));
  expect(() => {
    notes.notes_text_frame!.text = "\u0001";
  }).toThrow();
  expect(notes.part.blob).toEqual(unchanged);
});

it("keeps explicit publication and cancellation for notes handles", async () => {
  const source = await createPresentation({ slides: [{}] }, context);
  const controller = new AbortController();
  const deck = await Presentation(source, { signal: controller.signal });
  const notes = deck.slides[0]!.notes_slide;
  notes.notes_text_frame!.text = reference.saved;
  let published: Uint8Array | undefined;
  await deck.save({
    outputPath: "/notes.pptx",
    publishOutput: async (publication) => {
      published = publication.bytes;
    }
  });
  expect((await Presentation(published!)).slides[0]!.notes_slide.notes_text_frame!.text).toBe(
    reference.saved
  );
  const frame = notes.notes_text_frame!;
  controller.abort();
  expect(() => deck.slides[0]!.has_notes_slide).toThrowError(
    expect.objectContaining({ code: "cancelled" })
  );
  expect(() => {
    frame.text = "Cancelled";
  }).toThrowError(expect.objectContaining({ code: "cancelled" }));
});
