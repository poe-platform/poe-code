import { afterEach, expect, it, vi } from "vitest";
import { createPresentation } from "./creation.js";
import { loadShared, relPart } from "./masters.js";
import { createPackageView } from "./package-view.js";
import { Presentation } from "./presentation-model.js";
import * as relationships from "./relationships.js";
import { resourceContext } from "./resource-limits.js";
import type { Shape } from "./shapes.js";
import { storedArchive } from "../tests/fixtures/archive.js";

afterEach(() => vi.restoreAllMocks());

it.each([1, 12])("loads %i slides with constant graph builds and complete text", async (count) => {
  const expected = Array.from({ length: count }, (_, i) => [
    `Slide ${String(i).padStart(4, "0")}: café 東京 😀\nSecond paragraph`
  ]);
  const bytes = await createPresentation(
    {
      slides: expected.map(([text]) => ({
        shapes: [{ x: 0, y: 0, width: 914400, height: 914400, text: text! }]
      }))
    },
    resourceContext()
  );
  const builds = vi.spyOn(relationships, "readRelationshipGraph");
  const deck = await Presentation(bytes);
  expect(
    Array.from(deck.slides, (slide) =>
      Array.from(slide.shapes)
        .filter((shape): shape is Shape => shape.has_text_frame)
        .map((shape) => shape.text)
    )
  ).toEqual(expected);
  // Selection, validation, and one package-view admission, independent of slide count.
  expect(builds).toHaveBeenCalledTimes(3);
  const pkg = deck.part.package;
  const parts = pkg.parts;
  for (const part of parts) {
    expect(pkg.get_part(part.partname)).toBe(part);
    expect(pkg.get_part(part.partname)).toBe(part);
    expect(part.rels).toEqual(part.rels);
  }
  expect(pkg.get_part("/missing.xml")).toBeNull();
  expect(builds).toHaveBeenCalledTimes(3);
});

async function fixture() {
  const controller = new AbortController();
  const context = resourceContext({ signal: controller.signal });
  const state = await loadShared(await createPresentation({}, context), context);
  return { state, context, controller };
}

it("refreshes membership and relationships across edits, same-size replacements, and rollback", async () => {
  const { state, context } = await fixture();
  const pkg = createPackageView(state, context, () => {});
  const main = pkg.get_part(state.main)!;
  const original = main.rels;
  const rels = relPart(state.main);
  const empty = new TextEncoder().encode(
    '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"/>'
  );
  state.changes.set(rels, empty);
  expect(main.rels).toEqual([]);
  state.changes.set(rels, state.reader.get(rels));
  expect(main.rels).toEqual(original);
  state.changes.set("/added.xml", new TextEncoder().encode("<added/>"));
  const added = pkg.get_part("/added.xml")!;
  expect(added.blob).toEqual(state.changes.get("/added.xml"));
  state.changes.delete("/added.xml");
  state.changes.set("/other.xml", empty);
  expect(pkg.get_part("/added.xml")).toBeNull();
  expect(pkg.get_part("/other.xml")).not.toBeNull();
  expect(() => added.blob).toThrowError(expect.objectContaining({ code: "invalid-handle" }));
  state.deleted.add("/other.xml");
  expect(pkg.get_part("/other.xml")).toBeNull();
  state.deleted.delete("/other.xml");
  state.deleted.add("/docProps/core.xml");
  expect(pkg.get_part("/other.xml")).not.toBeNull();
  expect(pkg.get_part("/docProps/core.xml")).toBeNull();
  state.changes.clear();
  state.deleted.clear();
  expect(main.rels).toEqual(original);
  expect(pkg.get_part("/docProps/core.xml")).not.toBeNull();
  expect(pkg.get_part("/other.xml")).toBeNull();
});

it("revalidates malformed edits on cached lookups and recovers after rollback", async () => {
  const { state, context } = await fixture();
  const pkg = createPackageView(state, context, () => {});
  const part = pkg.get_part(state.main)!;
  const rels = relPart(state.main);
  state.changes.set(rels, new TextEncoder().encode("<broken>"));
  for (let i = 0; i < 2; i++) {
    expect(() => pkg.get_part(state.main)).toThrowError(
      expect.objectContaining({ code: "invalid-opc" })
    );
    expect(() => pkg.parts).toThrowError(expect.objectContaining({ code: "invalid-opc" }));
    expect(() => part.rels).toThrowError(expect.objectContaining({ code: "invalid-opc" }));
  }
  state.changes.clear();
  expect(pkg.get_part(state.main)).toBe(part);
  state.deleted.add(state.main);
  expect(() => pkg.get_part(state.main)).toThrowError(
    expect.objectContaining({ code: "missing-binding" })
  );
  expect(() => part.blob).toThrowError(expect.objectContaining({ code: "invalid-handle" }));
});

it.each(["maxBytes", "maxParts", "maxRelationships"] as const)(
  "preserves configured relationship %s admission limits",
  async (limit) => {
    const { state, context } = await fixture();
    const pkg = createPackageView(
      state,
      {
        ...context,
        relationshipLimits: { ...context.relationshipLimits, [limit]: 1 }
      },
      () => {}
    );
    for (let i = 0; i < 2; i++)
      expect(() => pkg.get_part(state.main)).toThrowError(
        expect.objectContaining({ code: "resource-limit" })
      );
  }
);

it("checks cancellation on cached lookups, listings, and relationships", async () => {
  const { state, context, controller } = await fixture();
  const pkg = createPackageView(state, context, () => {});
  const part = pkg.get_part(state.main)!;
  controller.abort();
  for (const read of [
    () => pkg.get_part(state.main),
    () => pkg.get_part("/missing.xml"),
    () => pkg.parts,
    () => part.rels
  ])
    expect(read).toThrowError(expect.objectContaining({ code: "cancelled" }));
});

it("enforces relationship limits again after a cached admission", async () => {
  const { state, context } = await fixture();
  const pkg = createPackageView(
    state,
    {
      ...context,
      relationshipLimits: {
        ...context.relationshipLimits,
        maxRelationships: state.index.inventory.relationships.length
      }
    },
    () => {}
  );
  const part = pkg.get_part(state.main)!;
  const rels = relPart(state.main);
  state.changes.set(
    rels,
    new TextEncoder().encode(
      new TextDecoder()
        .decode(state.reader.get(rels))
        .replace(
          "</Relationships>",
          '<Relationship Id="extra" Type="urn:test" Target="https://example.invalid" TargetMode="External"/></Relationships>'
        )
    )
  );
  expect(() => pkg.get_part(state.main)).toThrowError(
    expect.objectContaining({ code: "resource-limit" })
  );
  state.changes.clear();
  expect(pkg.get_part(state.main)).toBe(part);
});

it.each(["malformed", "dangling"])(
  "rejects %s relationships through the public loader",
  async (kind) => {
    const { state } = await fixture();
    const rels = relPart(state.main);
    const bytes = storedArchive(
      state.reader.names.map((name) => ({
        name: name.slice(1),
        bytes:
          name === rels
            ? new TextEncoder().encode(
                kind === "malformed"
                  ? "<broken>"
                  : '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="missing" Type="urn:test" Target="missing.xml"/></Relationships>'
              )
            : state.reader.get(name)
      }))
    );
    await expect(Presentation(bytes)).rejects.toMatchObject({ code: "invalid-opc" });
  }
);
