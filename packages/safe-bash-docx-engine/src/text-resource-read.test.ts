import { afterEach, expect, it, vi } from "vitest";
import { DocumentBudget } from "./budget.js";
import { openDocumentLocations } from "./locations.js";
import { LocationIndex } from "./location-index.js";
import { inspectDocumentParagraph, inspectDocumentParagraphs, inspectDocumentRun, inspectDocumentRuns } from "./text-resource-read.js";
import { paragraph, run, table, textContext, textFixture, w } from "../tests/fixtures/text.js";

afterEach(() => vi.restoreAllMocks());

const readers = [
  { kind: "paragraph" as const, list: inspectDocumentParagraphs, get: inspectDocumentParagraph },
  { kind: "run" as const, list: inspectDocumentRuns, get: inspectDocumentRun }
];

it.each(readers)("bounds $kind listing work linearly as the story grows", async ({ kind, list }) => {
  const costs: number[] = [];
  const traversals = vi.spyOn(LocationIndex.prototype, "textSelection");
  for (const count of [16, 32, 64]) {
    const input = await textFixture(`<w:p>${run("Coast").repeat(8)}</w:p>`.repeat(count));
    const budget = new DocumentBudget();
    const result = await list(input, {}, { ...textContext, budget });
    expect(result.items).toHaveLength(count * (kind === "run" ? 8 : 1));
    expect(traversals).toHaveBeenCalledTimes(1);
    traversals.mockClear();
    costs.push(budget.usage.work);
  }
  // A doubled story may add index/sort overhead, but must not quadruple traversal work.
  expect(costs[2]! / costs[1]!).toBeLessThan(2.6);
  expect(costs[1]! / costs[0]!).toBeLessThan(2.6);
});

it.each(readers)("services a scheduled abort after $kind selection, with no successful partial list", async ({ kind, list }) => {
  const input = await textFixture(`<w:p>${run("Coast").repeat(8)}</w:p>`.repeat(64));
  const before = input.slice();
  const document = await openDocumentLocations(input, textContext, "inventory");
  const prototype = Object.getPrototypeOf(document) as typeof document;
  const original = prototype.select;
  const controller = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  let fired = false;
  vi.spyOn(prototype, "select").mockImplementation(function (this: typeof document, ...args) {
    const result = original.apply(this, args);
    if (result[0]?.kind === kind && timer === undefined) timer = setTimeout(() => { fired = true; controller.abort(); }, 0);
    return result;
  });
  try {
    await expect(list(input, {}, { ...textContext, signal: controller.signal, budget: new DocumentBudget({}, controller.signal) }).then(() => "success")).rejects.toMatchObject({ code: "cancelled" });
    expect(fired).toBe(true);
    expect(input).toEqual(before);
  } finally { clearTimeout(timer); }
});

it.each(readers)("services a scheduled abort while assembling $kind results", async ({ list }) => {
  const input = await textFixture(`<w:p>${run("Coast").repeat(8)}</w:p>`.repeat(64));
  const document = await openDocumentLocations(input, textContext, "inventory");
  const prototype = Object.getPrototypeOf(document) as typeof document;
  const original = prototype.textResources;
  const controller = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  vi.spyOn(prototype, "textResources").mockImplementation(async function (this: typeof document, ...args) {
    const result = await original.apply(this, args);
    timer = setTimeout(() => controller.abort(), 0);
    return result;
  });
  try {
    await expect(list(input, {}, { ...textContext, signal: controller.signal }).then(() => "success")).rejects.toMatchObject({ code: "cancelled" });
  } finally { clearTimeout(timer); }
});

it.each(readers)("does not project unrelated text for a single $kind", async ({ get }) => {
  const input = await textFixture(paragraph("Selected") + `<w:p>${run("Unselected").repeat(64)}</w:p>`);
  const result = await get(input, { paragraph: 1, ...(get === inspectDocumentRun ? { run: 1 } : {}) }, {
    ...textContext, budget: new DocumentBudget({ matches: 1 })
  });
  expect(result.item.text).toBe("Selected");
});

it.each(readers)("preserves $kind locations, text, formatting and references across scoped stories", async ({ kind, list, get }) => {
  const field = (type: string) => `<w:r><w:fldChar w:fldCharType="${type}"/></w:r>`;
  const input = await textFixture(
    `<w:p><w:pPr><w:rPr><w:del w:id="9"/></w:rPr></w:pPr><w:r><w:rPr><w:b w:val="0"/><w:vanish/></w:rPr><w:t>🌊&#13;Sea</w:t><w:tab/><w:br/></w:r></w:p>` +
    `<w:p>${field("begin")}${run("Hidden instruction")}</w:p>` +
    `<w:p>${run("Still instruction")}${field("separate")}${run("Result")}${field("end")}<w:del w:id="1"><w:r><w:delText>Old</w:delText></w:r></w:del><w:ins w:id="2">${run("New")}</w:ins></w:p>` +
    table([paragraph("Outer") + table([paragraph("Inner")]), "<w:p/>"]) +
    `<w:sdt><w:sdtContent>${paragraph("Controlled")}</w:sdtContent></w:sdt>` +
    `<w:p><w:hyperlink r:id="header">${run("Linked")}</w:hyperlink><w:r><w:txbxContent>${paragraph("Box")}</w:txbxContent></w:r></w:p>` +
    '<w:sectPr><w:headerReference w:type="default" r:id="header"/></w:sectPr>', {
      header: { kind: "header", xml: `<w:hdr xmlns:w="${w}">${paragraph("Top")}</w:hdr>` },
      notes: { kind: "footnotes", xml: `<w:footnotes xmlns:w="${w}"><w:footnote w:id="2">${paragraph("Note")}</w:footnote></w:footnotes>` }
    });
  const before = input.slice();
  const document = await openDocumentLocations(input, textContext, "inventory");
  for (const scope of ["all-stories", "body", "headers", "footnotes", "text-boxes"] as const) {
    const result = await list(input, { scope }, textContext);
    expect(result.items.map(item => item.location)).toEqual(document.list(kind, { scope }));
    for (const item of result.items) {
      expect(item.text).toBe(document.text({ select: item.location.token }).text);
      expect((await get(input, { select: item.location.token }, textContext)).item).toEqual({ ...item, location: document.resolve(item.location.token) });
    }
  }
  const scoped = await list(input, { table: 1, cell: "A1", ...(kind === "run" ? { paragraph: 1 } : {}) }, textContext);
  expect(scoped.items.map(item => item.text)).toEqual(kind === "run" ? ["Outer"] : ["Outer", "Inner"]);
  expect(input).toEqual(before);
});

it.each(readers)("enforces $kind listing work, retained and aggregate output limits", async ({ list }) => {
  const input = await textFixture(paragraph("Sea") + paragraph("Coast"));
  const budget = new DocumentBudget();
  const result = await list(input, {}, { ...textContext, budget });
  const serializedOutput = new TextEncoder().encode(JSON.stringify(result)).length;
  await expect(list(input, {}, { ...textContext, budget: new DocumentBudget({ serializedOutput }) })).resolves.toEqual(result);
  for (const limits of [{ serializedOutput: serializedOutput - 1 }, { work: budget.usage.work - 1 }, { retainedBytes: budget.usage.retainedBytes - 1 }]) {
    await expect(list(input, {}, { ...textContext, budget: new DocumentBudget(limits) })).rejects.toMatchObject({ code: "limit-exceeded" });
  }
});
