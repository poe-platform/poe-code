import { expect, it } from "vitest";
import { admitFontMetrics } from "./font-metrics.js";
import { fitFrameXml } from "./text-fitting.js";
import { parseXmlPart } from "./xml.js";

const ns = "http://schemas.openxmlformats.org/drawingml/2006/main";
const metrics = admitFontMetrics({
  family: "Calibri",
  bold: false,
  italic: false,
  unitsPerEm: 10,
  lineHeight: 10,
  advances: { A: 5, " ": 2, "•": 5, "1": 5, ".": 2 }
});
function frame(paragraph: string, body = "") {
  return parseXmlPart(
    new TextEncoder().encode(
      `<a:txBody xmlns:a="${ns}"><a:bodyPr lIns="0" rIns="0" tIns="0" bIns="0" ${body}/><a:p>${paragraph}</a:p></a:txBody>`
    ),
    { maxBytes: 8192, maxNodes: 100, maxDepth: 16 }
  );
}
const text = "<a:r><a:t>AA</a:t></a:r>";

it.each([
  ["plain", text, "", 40, 40, 40],
  [
    "bullet",
    '<a:pPr marL="254000" indent="-254000"><a:buChar char="•"/></a:pPr>' + text,
    "",
    40,
    40,
    20
  ],
  [
    "numbering",
    '<a:pPr marL="254000" indent="-254000"><a:buAutoNum type="arabicPeriod"/></a:pPr>' + text,
    "",
    40,
    40,
    20
  ],
  ["indent", '<a:pPr marL="127000" marR="63500" indent="63500"/>' + text, "", 40, 40, 20],
  [
    "tabs",
    '<a:pPr><a:tabLst><a:tab pos="254000" algn="l"/></a:tabLst></a:pPr><a:r><a:t>A\tA</a:t></a:r>',
    "",
    30,
    40,
    20
  ],
  ["tracking", '<a:r><a:rPr spc="200"/><a:t>AA</a:t></a:r>', "", 22, 40, 20],
  ["baseline", '<a:r><a:rPr baseline="50000"/><a:t>AA</a:t></a:r>', "", 40, 30, 20],
  ["columns", "<a:r><a:t>AA AA AA AA</a:t></a:r>", 'numCol="2" spcCol="127000"', 50, 40, 20],
  ["vertical", text, 'vert="vert"', 40, 20, 20],
  ["rotation", text, 'rot="5400000"', 40, 20, 20],
  [
    "paragraph spacing",
    '<a:pPr><a:spcBef><a:spcPts val="500"/></a:spcBef><a:spcAft><a:spcPts val="500"/></a:spcAft></a:pPr>' +
      text,
    "",
    40,
    30,
    20
  ]
] as const)(
  "measures %s and retains its layout",
  (_kind, paragraph, body, width, height, expected) => {
    const xml = frame(paragraph, body);
    const result = fitFrameXml(xml, { metrics, maxSize: 40 }, width, height);
    expect(result.size).toBe(expected);
    const output = new TextDecoder().decode(result.xml.bytes());
    expect(output).toContain(`sz="${expected * 100}"`);
    if (body) for (const attr of body.split(" ")) expect(output).toContain(attr);
    for (const attribute of [
      'marL="254000"',
      'marL="127000"',
      'marR="63500"',
      'indent="63500"',
      'indent="-254000"',
      'spc="200"',
      'baseline="50000"'
    ])
      if (paragraph.includes(attribute)) expect(output).toContain(attribute);
  }
);

it("does not change a rich frame when the minimum cannot fit", () => {
  const xml = frame('<a:pPr marL="254000"><a:buChar char="•"/></a:pPr>' + text);
  const before = xml.bytes();
  expect(() => fitFrameXml(xml, { metrics, minSize: 30, maxSize: 40 }, 40, 40)).toThrowError(
    expect.objectContaining({ code: "unsupported-edit" })
  );
  expect(xml.bytes()).toEqual(before);
});

it("retains paragraph and run layout properties, including inherited list defaults", () => {
  let xml = frame(
    '<a:pPr lvl="1"><a:spcAft><a:spcPts val="300"/></a:spcAft></a:pPr><a:r><a:rPr baseline="-25000"/><a:t>AA</a:t></a:r>'
  );
  xml = xml.spliceChildren(xml.root, 1, 0, [
    `<a:lstStyle xmlns:a="${ns}"><a:lvl2pPr marL="127000"><a:defRPr spc="200"/></a:lvl2pPr></a:lstStyle>`
  ]);
  const result = fitFrameXml(xml, { metrics, maxSize: 40 }, 32, 28);
  expect(result.size).toBe(20);
  const output = new TextDecoder().decode(result.xml.bytes());
  expect(output).toContain('baseline="-25000"');
  expect(output).toContain('spc="200"');
  expect(output).toContain('val="300"');
  expect(output).toContain('lvl="1"');
});

it.each(["r", "ctr", "dec"])("aligns %s tabs using the following text metrics", (alignment) => {
  const xml = frame(
    `<a:pPr><a:tabLst><a:tab pos="254000" algn="${alignment}"/></a:tabLst></a:pPr><a:r><a:t>A\tA.A</a:t></a:r>`
  );
  const result = fitFrameXml(xml, { metrics, maxSize: 20, wrap: false }, 40, 40);
  expect(result.size).toBe(20);
  expect(new TextDecoder().decode(result.xml.bytes())).toContain(`algn="${alignment}"`);
});

it("measures stacked vertical glyphs and an oblique rotated bounding box", () => {
  const stacked = fitFrameXml(frame(text, 'vert="eaVert"'), { metrics, maxSize: 40 }, 40, 20);
  expect(stacked.size).toBe(20); // Two 20pt columns, one upright glyph each.
  const rotated = fitFrameXml(frame(text, 'rot="2700000"'), { metrics, maxSize: 40 }, 40, 40);
  expect(rotated.size).toBe(28); // 28 * sqrt(2) fits, 29 * sqrt(2) does not.
});

it("keeps the existing explicit fractional line spacing contract", () => {
  const result = fitFrameXml(frame(text), { metrics, maxSize: 40, lineSpacing: 0.5 }, 40, 20);
  expect(result.size).toBe(40);
});

it("rejects unavailable bullet metrics and impossible column gaps atomically", () => {
  for (const xml of [
    frame('<a:pPr><a:buChar char="?"/></a:pPr>' + text),
    frame(text, 'numCol="2" spcCol="1270000"')
  ]) {
    const before = xml.bytes();
    expect(() => fitFrameXml(xml, { metrics }, 40, 40)).toThrowError(
      expect.objectContaining({ code: "unsupported-edit" })
    );
    expect(xml.bytes()).toEqual(before);
  }
});

it("requires the actual full-width numbering glyphs", () => {
  const xml = frame(
    '<a:pPr marL="254000" indent="-254000"><a:buAutoNum type="arabicDbPeriod"/></a:pPr>' + text
  );
  expect(() => fitFrameXml(xml, { metrics, maxSize: 20 }, 40, 40)).toThrowError(
    expect.objectContaining({ code: "unsupported-edit" })
  );
});

it("bounds the cross-axis width of upright vertical glyphs", () => {
  const wide = admitFontMetrics({
    family: "Calibri",
    bold: false,
    italic: false,
    unitsPerEm: 10,
    lineHeight: 10,
    advances: { A: 20 }
  });
  const result = fitFrameXml(
    frame("<a:r><a:t>A</a:t></a:r>", 'vert="eaVert"'),
    { metrics: wide, maxSize: 40 },
    20,
    100
  );
  expect(result.size).toBe(10);
});

// DrawingML cap changes display, while the stored text remains unchanged.
it.each(["all", "small"])("fits %s capitals using a conservative uppercase bound", (cap) => {
  const xml = frame(`<a:r><a:rPr cap="${cap}"/><a:t>aa</a:t></a:r>`);
  const result = fitFrameXml(xml, { metrics, maxSize: 40 }, 20, 40);
  expect(result.size).toBe(20);
  const output = new TextDecoder().decode(result.xml.bytes());
  expect(output).toContain(`cap="${cap}"`);
  expect(output).toContain(">aa</a:t>");
  expect(output).toContain('sz="2000"');
});
