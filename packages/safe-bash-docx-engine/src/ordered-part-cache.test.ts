import { expect, it, vi } from "vitest";
import { DocumentSession } from "./document-session.js";
import { DocumentBudget } from "./budget.js";
import { openDocumentLocations } from "./locations.js";
import { admittedXml } from "./admission.js";
import { validateXmlDialect } from "./dialect.js";
import { parseDocumentXml } from "./package-xml.js";
import { indexLocationPart } from "./location-part-index.js";
import { validateDocumentArchive } from "./validation.js";
import * as carriers from "./shape-carriers.js";
import * as compatibility from "./compatibility.js";
import { paragraph, r, textContext, textFixture, w } from "../tests/fixtures/text.js";

async function fixture() {
  return textFixture(paragraph("First") + '<w:sectPr><w:headerReference w:type="default" r:id="header1"/></w:sectPr>', {
    header1: { kind: "header", xml: `<w:hdr xmlns:w="${w}">${paragraph("Header one")}</w:hdr>` },
    header2: { kind: "header", xml: `<w:hdr xmlns:w="${w}">${paragraph("Header two")}</w:hdr>` },
    styles: { kind: "styles", xml: `<w:styles xmlns:w="${w}"><w:style w:styleId="Normal" w:type="paragraph"/></w:styles>` }
  });
}

it("reuses unchanged part projections across ordered edits and resolves changed relationships afresh", async () => {
  const input = await fixture();
  const budget = new DocumentBudget({}, textContext.signal);
  const session = await DocumentSession.open(input, { ...textContext, budget, encoding: { order: "input", compression: "store" } });
  const census = vi.spyOn(carriers, "collectShapeCarriers");
  try {
    const first = await openDocumentLocations(input, session.context, "inventory");
    const originalToken = first.list("paragraph")[0]!.token;
    const initialCalls = census.mock.calls.length;
    await session.stage({ ...session.baseline, members: session.baseline.members.map(member => ({ ...member,
      bytes: new TextEncoder().encode(new TextDecoder().decode(member.bytes)
        .replace("First", "Second")
        .replace('Target="header1.xml"', 'Target="header2.xml"'))
    })) });
    const second = await openDocumentLocations(input, session.context, "inventory");
    expect(second.text({ scope: "body" }).text).toContain("Second");
    expect(second.text({ scope: "headers" }).text).toContain("Header two");
    expect(() => second.resolve(originalToken)).toThrow("stale");
    expect(census.mock.calls.length - initialCalls).toBe(2);
    const beforeRead = census.mock.calls.length;
    await openDocumentLocations(input, session.context, "inventory");
    expect(census.mock.calls).toHaveLength(beforeRead);
  } finally { census.mockRestore(); }
});

it("retains dialect checks only for immutable unchanged XML, including stricter budget views", async () => {
  const input = await fixture();
  const signal = new AbortController();
  const budget = new DocumentBudget({}, signal.signal);
  const session = await DocumentSession.open(input, { ...textContext, signal: signal.signal, budget, encoding: { order: "input", compression: "store" } });
  const view = vi.spyOn(compatibility, "MarkupCompatibility");
  try {
    const before = budget.usage.work;
    await session.stage(session.baseline);
    await session.snapshot();
    // Successful dialect walks do not need another compatibility view.
    expect(view.mock.calls.filter(([root]) => root.namespace === w).length).toBe(0);
    expect(budget.usage.work).toBeGreaterThan(before);
    await expect(openDocumentLocations(input, { ...session.context, budget: budget.lower({ work: 1 }) }, "inventory"))
      .rejects.toMatchObject({ code: "limit-exceeded" });
    signal.abort();
    await expect(openDocumentLocations(input, session.context, "inventory")).rejects.toMatchObject({ code: "cancelled" });
  } finally { view.mockRestore(); }
});

it("revalidates changed XML, content types and relationship targets", async () => {
  const input = await fixture();
  for (const [part, from, to] of [
    ["word/header1.xml", w, "http://purl.oclc.org/ooxml/wordprocessingml/main"],
    ["[Content_Types].xml", "wordprocessingml.header+xml", "wordprocessingml.styles+xml"],
    ["word/_rels/document.xml.rels", `${r}/header`, `${r}/styles`]
  ]) {
    const session = await DocumentSession.open(input, { ...textContext, encoding: { order: "input", compression: "store" } });
    await openDocumentLocations(input, session.context, "inventory");
    await session.stage({ ...session.baseline, members: session.baseline.members.map(member => member.name === part
      ? { ...member, bytes: new TextEncoder().encode(new TextDecoder().decode(member.bytes).replace(from!, to!)) } : member) });
    await expect(session.snapshot()).rejects.toMatchObject({ code: "invalid-package" });
  }
});

it("keeps semantic reference validation after warming unchanged part caches", async () => {
  const input = await fixture();
  const budget = new DocumentBudget({}, textContext.signal);
  const session = await DocumentSession.open(input, { ...textContext, budget, encoding: { order: "input", compression: "store" } });
  expect(validateDocumentArchive(session.baseline, {}, budget).valid).toBe(true);
  const changed = { ...session.baseline, members: session.baseline.members.map(member => member.name === "word/document.xml"
    ? { ...member, bytes: new TextEncoder().encode(new TextDecoder().decode(member.bytes).replace('r:id="header1"', 'r:id="missing"')) } : member) };
  expect(validateDocumentArchive(changed, {}, budget).diagnostics).toEqual(expect.arrayContaining([expect.objectContaining({ code: "relationship-reference" })]));
});

it("replays cache reservations and keys dialect and compatibility independently", async () => {
  const input = await fixture();
  const budget = new DocumentBudget({}, textContext.signal);
  const session = await DocumentSession.open(input, { ...textContext, budget, encoding: { order: "input", compression: "store" } });
  const member = session.baseline.members.find(member => member.name === "word/document.xml")!;
  const root = session.baseline[admittedXml]!.get(member.bytes)!;
  const view = validateXmlDialect(root, "transitional", undefined, budget);
  const start = budget.usage;
  expect(validateXmlDialect(root, "transitional", undefined, budget.lower({}))).toBe(view);
  const work = budget.usage.work - start.work, retained = budget.usage.retainedBytes - start.retainedBytes;
  expect(work).toBeGreaterThan(0);
  expect(retained).toBeGreaterThan(0);
  expect(() => validateXmlDialect(root, "transitional", undefined, budget.lower({ work: budget.usage.work + work - 1 }))).toThrow("work limit");
  expect(() => validateXmlDialect(root, "transitional", undefined, budget.lower({ retainedBytes: budget.usage.retainedBytes + retained - 1 }))).toThrow("retainedBytes limit");
  expect(() => validateXmlDialect(root, "strict", undefined, budget)).toThrow("opposite");
  expect(validateXmlDialect(root, "transitional", { understoodNamespaces: [w, r] }, budget)).not.toBe(view);
  const index = indexLocationPart(root, "/word/document.xml", "transitional", budget);
  expect(indexLocationPart(root, "/word/document.xml", "transitional", budget.lower({}))).toBe(index);
  expect(() => indexLocationPart(root, "/word/document.xml", "transitional", budget.lower({ work: budget.usage.work + index.work - 1 }))).toThrow("work limit");
  expect(() => indexLocationPart(root, "/word/document.xml", "transitional", budget.lower({ retainedBytes: budget.usage.retainedBytes + index.retainedBytes - 1 }))).toThrow("retainedBytes limit");
  const controller = new AbortController();
  controller.abort();
  const cancelled = budget.lower({}, controller.signal);
  expect(() => validateXmlDialect(root, "transitional", undefined, cancelled)).toThrow("cancelled");
  expect(() => indexLocationPart(root, "/word/document.xml", "transitional", cancelled)).toThrow("cancelled");
});

it("does not retain derivations for caller-mutable XML roots", () => {
  const budget = new DocumentBudget();
  const root = parseDocumentXml(new TextEncoder().encode(`<w:p xmlns:w="${w}"/>`), {}, budget).root;
  expect(validateXmlDialect(root, "transitional", undefined, budget)).not.toBe(validateXmlDialect(root, "transitional", undefined, budget));
  expect(indexLocationPart(root, "/word/document.xml", "transitional", budget)).not.toBe(indexLocationPart(root, "/word/document.xml", "transitional", budget));
});
