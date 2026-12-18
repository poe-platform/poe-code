import { expect, it } from "vitest";
import { createMemoryFuseFileSystem, readFuseDirectory } from "@poe-code/safe-fs";
import { parseXmlPart } from "./xml.js";
import { resolveTextStyles } from "./text-style-resolution.js";
import { openRetainedTextStyles } from "./retained-text-styles.js";
import { literal } from "./retained-values.js";

// DrawingML color contract: scRGB is linear, HSL uses 60000ths of a degree,
// percentages use 1000ths of a percent, transforms apply in document order.
const cases = [
  ['<a:srgbClr val="aBc123"/>', "ABC123", null],
  ['<a:srgbClr val="FF0000"><a:lumMod val="50000"/></a:srgbClr>', "800000", null],
  ['<a:srgbClr val="000000"><a:tint val="50000"/></a:srgbClr>', "BCBCBC", null],
  ['<a:srgbClr val="FFFFFF"><a:shade val="50000"/></a:srgbClr>', "BCBCBC", null],
  ['<a:srgbClr val="FF0000"><a:lumMod val="50000"/><a:lumOff val="25000"/></a:srgbClr>', "FF0000", null],
  ['<a:srgbClr val="FF0000"><a:lumOff val="25000"/><a:lumMod val="50000"/></a:srgbClr>', "BF0000", null],
  ['<a:srgbClr val="FF0000"><a:hueOff val="7200000"/></a:srgbClr>', "00FF00", null],
  ['<a:scrgbClr r="50000" g="0" b="100000"/>', "BC00FF", null],
  ['<a:scrgbClr r="50%" g="0%" b="100%"/>', "BC00FF", null],
  ['<a:hslClr hue="14400000" sat="100000" lum="50000"/>', "0000FF", null],
  ['<a:prstClr val="dkBlue"/>', "00008B", null],
  ['<a:sysClr val="windowText" lastClr="123456"/>', "123456", null],
  ['<a:schemeClr val="tx1"><a:lumMod val="50000"/></a:schemeClr>', "008000", null],
  ['<a:schemeClr val="accent2"><a:lumOff val="25000"/></a:schemeClr>', "FF0000", null],
  ['<a:srgbClr val="FF0000"><a:comp/></a:srgbClr>', "00FFFF", null],
  ['<a:srgbClr val="FFFFFF"><a:inv/></a:srgbClr>', "000000", null],
  ['<a:srgbClr val="FF0000"><a:gray/></a:srgbClr>', "383838", null],
  ['<a:srgbClr val="808080"><a:gamma/><a:invGamma/></a:srgbClr>', "808080", null],
  ['<a:srgbClr val="FF0000"><a:satMod val="0"/></a:srgbClr>', "808080", null],
  ['<a:srgbClr val="00FF00"><a:hueMod val="50000"/></a:srgbClr>', "FFFF00", null],
  ['<a:srgbClr val="000000"><a:red val="50000"/><a:greenOff val="100000"/><a:blueMod val="50000"/></a:srgbClr>', "BCFF00", null],
  ['<a:srgbClr val="ABCDEF"><a:alphaMod val="100000"/><a:alphaOff val="0"/></a:srgbClr>', "ABCDEF", null],
  ['<a:srgbClr val="ABCDEF"><a:lumMod xmlns:a="urn:foreign" val="50000"/></a:srgbClr>', null, "color-transform"],
  ['<a:srgbClr val="ABCDEF"><a:lumMod val="50000"><a:shade val="100000"/></a:lumMod></a:srgbClr>', null, "color-transform"],
  ['<a:srgbClr val="ABCDEF"><a:future val="1"/></a:srgbClr>', null, "color-transform"],
  ['<a:srgbClr val="ABCDEF"><a:alpha val="50000"/></a:srgbClr>', null, "color-transform"],
  ['<a:srgbClr val="ABCDEF"><a:alpha val="100000"/></a:srgbClr>', "ABCDEF", null],
  ['<a:srgbClr val="ABCDEF"><a:lumMod val="oops"/></a:srgbClr>', null, "color-transform"],
  ['<a:srgbClr val="broken"/>', null, "invalid-rgb"],
  ['<a:sysClr val="windowText"/>', null, "color-kind-unavailable"],
  ['<a:prstClr val="unknown"/>', null, "color-kind-unavailable"],
  ['<a:hslClr hue="0" sat="bad" lum="50000"/>', null, "color-kind-unavailable"],
  ['<a:schemeClr val="missing"/>', null, "theme-color-unavailable"]
] as const;

for (const strict of [false, true]) it(`resolves DrawingML colors through both style APIs, strict=${strict}`, async () => {
  const a = strict ? "http://purl.oclc.org/ooxml/drawingml/main" : "http://schemas.openxmlformats.org/drawingml/2006/main";
  const p = strict ? "http://purl.oclc.org/ooxml/presentationml/main" : "http://schemas.openxmlformats.org/presentationml/2006/main";
  const files = {
    slide: `<p:sld xmlns:p="${p}" xmlns:a="${a}"><p:cSld><p:spTree><p:sp><p:nvSpPr><p:cNvPr id="2"/></p:nvSpPr><p:txBody><a:p>${cases.map(([color]) => `<a:r><a:rPr><a:solidFill>${color}</a:solidFill></a:rPr><a:t>Color</a:t></a:r>`).join("")}</a:p></p:txBody></p:sp></p:spTree></p:cSld></p:sld>`,
    master: `<p:sldMaster xmlns:p="${p}"><p:clrMap tx1="accent1"/></p:sldMaster>`,
    theme: `<a:theme xmlns:a="${a}"><a:themeElements><a:clrScheme><a:accent1><a:hslClr hue="7200000" sat="100000" lum="50000"/></a:accent1><a:accent2><a:prstClr val="red"><a:lumMod val="50000"/></a:prstClr></a:accent2></a:clrScheme></a:themeElements></a:theme>`
  };
  const buffered = Object.fromEntries(Object.entries(files).map(([key, xml]) => [key, { part: `/${key}.xml`, root: parseXmlPart(new TextEncoder().encode(xml), { maxBytes: 20000, maxNodes: 2000, maxDepth: 30 }).root }])) as unknown as Parameters<typeof resolveTextStyles>[0];
  const before = JSON.stringify(buffered);
  const records = resolveTextStyles(buffered);
  for (const [i, [, value, reason]] of cases.entries()) expect(records[i]!.properties.color, cases[i]![0]).toMatchObject({ value, reason, status: reason ? "unresolved" : "resolved", source: { part: "/slide.xml", layer: "run" } });
  expect(records[12]!.properties.color).toMatchObject({ token: "tx1", references: [{ part: "/master.xml", layer: "color-map" }, { part: "/theme.xml", layer: "theme" }] });
  expect(JSON.stringify(buffered)).toBe(before);
  const fs = createMemoryFuseFileSystem();
  const retained = Object.fromEntries(Object.entries(files).map(([key, xml]) => [key, { part: `/${key}.xml`, source: () => literal(xml) }])) as unknown as Parameters<typeof openRetainedTextStyles>[0];
  const session = await openRetainedTextStyles(retained, { workingStorage: { fs, directory: "/", cacheBytes: 16384 } });
  try {
    let i = 0;
    for await (const record of session.records()) {
      const color = record.properties.color;
      let value: string | null = null;
      if (typeof color.value === "function") { value = ""; for await (const bytes of color.value()) value += new TextDecoder().decode(bytes); }
      const [, expected, reason] = cases[i++]!;
      expect({ value, reason: color.reason, status: color.status }).toEqual({ value: expected, reason, status: reason ? "unresolved" : "resolved" });
    }
    expect(i).toBe(cases.length);
  } finally { await session.close(); }
  expect(await readFuseDirectory(fs, "/")).toEqual([]);
});
