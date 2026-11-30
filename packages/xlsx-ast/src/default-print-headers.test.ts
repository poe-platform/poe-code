import { expect, it } from "vitest";
import { metadataNode } from "@poe-code/spreadsheet-engine/codecs/xlsx-write-support";
import type { MetadataNode as SourceNode } from "@poe-code/spreadsheet-engine/codecs/xlsx-write-support";
import { readXlsxMetadata } from "./xlsx-metadata.js";
const node = (name: string, children: SourceNode[] = [], text = ""): SourceNode => ({ name,
  namespace: "http://schemas.openxmlformats.org/spreadsheetml/2006/main", attributes: {}, children, text });
it.each([
  [],
  [node("pageMargins")],
  [node("headerFooter")],
  [node("headerFooter", [node("oddHeader")])]
].map(children => ({children})))("imports omitted XLSX print headers as blank: %j", ({children}) => {
  const records = readXlsxMetadata(node("worksheet", children));
  const print = metadataNode(records.find(record => record.kind === "PrintInformation")?.data ?? null);
  expect(print?.children.filter(child => child.name === "Header" || child.name === "Footer").map(child => [child.name, child.attributes])).toEqual([
    ["Header", {Left: "", Middle: "", Right: ""}], ["Footer", {Left: "", Middle: "", Right: ""}]
  ]);
});
it("retains an explicit header while defaulting only the missing footer", () => {
  const records = readXlsxMetadata(node("worksheet", [node("headerFooter", [node("oddHeader", [], "&LReport&C&A&R&P")])]));
  const print = metadataNode(records.find(record => record.kind === "PrintInformation")!.data)!;
  expect(print.children.find(child => child.name === "Header")?.attributes).toEqual({Left: "Report", Middle: "&[TAB]", Right: "&[PAGE]"});
  expect(print.children.find(child => child.name === "Footer")?.attributes).toEqual({Left: "", Middle: "", Right: ""});
});

it("separates header font controls, fields and literal ampersands", () => {
  const records = readXlsxMetadata(node("worksheet", [node("headerFooter", [node("oddHeader", [],
    '&L&"Times New Roman,Bold Italic"&12Left&C&&[PAGE] &&P &Q &0 &410&"Arial,Regular"&24&A&R&P&N&D&T&F&Z')])]));
  const print = metadataNode(records.find(record => record.kind === "PrintInformation")!.data)!;
  const header = print.children.find(child => child.name === "Header")!;
  expect(header.attributes).toEqual({ Left: "Left", Middle: "&[PAGE] &P &Q &0 &410&[TAB]", Right: "&[PAGE]&[PAGES]&[DATE]&[TIME]&[FILE]&[PATH]" });
  expect(header.children.map(run => [run.attributes, run.text])).toEqual([
    [{ Section: "Left", Family: "Times New Roman", Bold: "1", Italic: "1", Size: "12" }, "Left"],
    [{ Section: "Middle" }, "&[PAGE] &P &Q &0 &410"],
    [{ Section: "Middle", Family: "Arial", Bold: "0", Italic: "0", Size: "24", Field: "TAB" }, ""],
    ...["PAGE", "PAGES", "DATE", "TIME", "FILE", "PATH"].map(Field => [{ Section: "Right", Field }, ""])
  ]);
});

it("retains incomplete font controls and resumes each section's formatting", () => {
  const records = readXlsxMetadata(node("worksheet", [node("headerFooter", [node("oddHeader", [], '&L&12a&C&24b&Lc&Bd&Ie&Bf&"unfinished&')])]));
  const print = metadataNode(records.find(record => record.kind === "PrintInformation")!.data)!;
  const runs = print.children.find(child => child.name === "Header")!.children;
  expect(runs.map(run => [run.text, run.attributes])).toEqual([
    ["a", { Section: "Left", Size: "12" }], ["b", { Section: "Middle", Size: "24" }],
    ["c", { Section: "Left", Size: "12" }], ["d", { Section: "Left", Size: "12", Bold: "1" }],
    ["e", { Section: "Left", Size: "12", Bold: "1", Italic: "1" }],
    ['f&"unfinished&', { Section: "Left", Size: "12", Bold: "0", Italic: "1" }]
  ]);
});

it("resolves header theme colors, tint, fields and section-local underline toggles", () => {
  const theme = node("theme", [node("themeElements", [node("clrScheme", [
    { ...node("dk2", [ { ...node("srgbClr"), attributes: { val: "0000FF" } } ]) },
    { ...node("dk1", [ { ...node("sysClr"), attributes: { val: "windowText", lastClr: "123456" } } ]) }
  ])])]);
  const records = readXlsxMetadata(node("worksheet", [node("headerFooter", [node("oddHeader", [],
    '&C&U&K03+000&P&U&K01+000reset&K03+100white&K03-100black&Lleft&C&&U&&KFF0000')])]), theme);
  const print = metadataNode(records.find(record => record.kind === "PrintInformation")!.data)!;
  expect(print.children.find(child => child.name === "Header")!.children.map(run => [run.text, run.attributes])).toEqual([
    ["", { Section: "Middle", Underline: "1", Color: "0000FF", Field: "PAGE" }],
    ["reset", { Section: "Middle", Underline: "0", Color: "123456" }],
    ["white", { Section: "Middle", Underline: "0", Color: "FFFFFF" }],
    ["black", { Section: "Middle", Underline: "0", Color: "000000" }],
    ["left", { Section: "Left" }],
    ["&U&KFF0000", { Section: "Middle", Underline: "0", Color: "000000" }]
  ]);
});
