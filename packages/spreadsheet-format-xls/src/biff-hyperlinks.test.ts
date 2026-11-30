import { readFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { expect, it } from "vitest";
import type { CapabilityContext } from "@poe-code/spreadsheet-engine/contracts";
import { biffNode } from "./biff-metadata.js";
import { readBiff } from "./biff.js";
import { readBiffHyperlink } from "./biff-hyperlinks.js";
import { Binary, readCfb } from "./biff-binary.js";
const context: CapabilityContext = { signal: new AbortController().signal, own() {},
  environment: { env: {}, locale: "C", timezone: "UTC" },
  limits: { inputBytes: 100000, outputBytes: 100000, cells: 100, sheets: 3, operations: 10000 } };
// Apache POI, 52401ba0d834014c098a60873f24022ee401df3f/test-data/spreadsheet/WithHyperlink.xls
const fixture = readFileSync(new URL("./fixtures/with-hyperlink.xls", import.meta.url));
function stream(): Uint8Array { return new Uint8Array(readCfb(fixture, context).get("Workbook")!); }
it("pins the original workbook", () => {
  expect(createHash("sha256").update(fixture).digest("hex")).toBe("c85cc593fc2fdb5bb4f0e35b0f150c7f79d9772b13dac2fa3f25ec162d2cfd5a");
});
for (const target of ["http://poi.apache.org/", "https://example.test/a"]) it(`imports explicit HLINK ${target}`, async () => {
  const bytes = stream(); bytes.set(Buffer.from(target + "\0", "utf16le"), 2108);
  const book = await readBiff(bytes, context);
  expect(book.sheets.map(s => s.name)).toEqual(["Sheet1", "Sheet2", "Sheet3"]);
  const cells = book.sheets[0]!.cells;
  expect(cells.find(c => c.row === 4 && c.column === 0)).toMatchObject({ value: { kind: "string", value: "Foo" },
    style: { gnumeric: { children: expect.arrayContaining([biffNode("HyperLink", { type: "GnmHLinkURL", target })]) } } });
  expect(cells.find(c => c.row === 3 && c.column === 0)?.value).toEqual({ kind: "string", value: "URL is http://poi.apache.org/" });
  expect(JSON.stringify(cells.find(c => c.row === 3 && c.column === 0)?.style)).not.toContain("HyperLink");
});
for (const [offset, value] of [[2044, 5], [2048, 256], [2076, 0xffffffff], [2104, 0xffffffff]] as const)
it(`rejects malformed hyperlink field at ${offset}`, async () => {
  const bytes = stream(); const view = new DataView(bytes.buffer);
  if (offset < 2052) view.setUint16(offset, value, true); else view.setUint32(offset, value, true);
  await expect(readBiff(bytes, context)).rejects.toThrow();
});

it("applies ranges only to cells within their inclusive bounds", async () => {
  const bytes = stream(); const view = new DataView(bytes.buffer);
  view.setUint16(2044, 2, true); view.setUint16(2046, 4, true);
  const book = await readBiff(bytes, context);
  for (const cell of book.sheets[0]!.cells) {
    expect(JSON.stringify(cell.style).includes("HyperLink")).toBe(cell.column === 0 && cell.row >= 2 && cell.row <= 4);
  }
});

it("rejects truncated hyperlink records before reading their payloads", () => {
  const payload = stream().subarray(2044, 2178);
  for (let length = 0; length < payload.length; length++) {
    expect(() => readBiffHyperlink(new Binary(payload.subarray(0, length)))).toThrow();
  }
});
