import {expect, it} from "vitest";
import {defaultSsconvertLimits} from "@poe-code/spreadsheet-engine";
import {parseXmlStream} from "@poe-code/safe-fs/xml";
import {readXlsxString} from "./xlsx-styles.js";

it.each(["is", "si"])("preserves empty formatted runs in %s strings", async tag => {
  const context = {signal: new AbortController().signal, own() {}, limits: defaultSsconvertLimits,
    environment: {env: {}, locale: "C", timezone: "UTC"}};
  for (const [content, richText] of [
    ["<t/>", undefined],
    ["<r><t/></r>", undefined],
    ["<r><rPr/><t/></r>", [{start: 0, end: 0, attributes: {}}]],
    ["<r><rPr><b/></rPr><t/></r>", [{start: 0, end: 0, attributes: {bold: 1}}]]
  ] as const) {
    const node = await parseXmlStream([`<${tag} xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">${content}</${tag}>`]);
    expect(readXlsxString(node, context)).toEqual({value: "", ...(richText ? {richText} : {})});
  }
});
