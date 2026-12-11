import { expect, it } from "vitest";
import { PdfDocument, type SavePdfOptions } from "../index.js";

for (const options of [{}, { incremental: true }, { objectStreams: "generate" }] satisfies SavePdfOptions[]) {
  it.each([
    { name: "apex", region: [140, 140, 180, 175], remaining: 0 },
    { name: "endpoint", region: [10, 10, 50, 30], remaining: 0 },
    { name: "disjoint", region: [0, 200, 30, 230], remaining: 1 },
  ] as const)(`redacts the $name region and persists curve removal with ${JSON.stringify(options)}`, ({ region, remaining }) => {
    const original = PdfDocument.create();
    original.addPage([300, 240]).setRawContentStream(
      "q 1 0 0 RG 12 w 20 20 m 200 200 200 200 40 20 c S Q\n" +
      "q 0 0 1 rg 240 20 30 30 re f Q"
    );
    const doc = PdfDocument.load(original.save());
    const before = doc.getPage(0).evaluateDisplayList().paths;
    expect(before).toHaveLength(2);
    expect(before[0]!.segments.some(segment => segment.kind === "cubic")).toBe(true);

    doc.getPage(0).redact(region);
    const saved = PdfDocument.load(doc.save(options));
    const paths = saved.getPage(0).evaluateDisplayList().paths;
    expect(paths.filter(path => path.segments.some(segment => segment.kind === "cubic"))).toHaveLength(remaining);
    expect(paths).toContainEqual(before[1]);
    const streams = [...saved.cos.objects.values()].flatMap(({ value }) =>
      value.kind === "stream" ? [new TextDecoder().decode(saved.cos.decodeStream(value))] : []
    ).join("\n");
    expect(streams.includes("200 200 200 200 40 20 c")).toBe(remaining === 1);
  });
}

it.each([
  { curve: "200 200 40 20 v", transform: "", region: [95, 90, 120, 110] },
  { curve: "200 200 40 20 y", transform: "", region: [95, 90, 120, 110] },
  { curve: "200 200 200 200 40 20 c", transform: "0 1 -1 0 240 0 cm", region: [65, 140, 100, 180] },
] as const)("removes curved interiors for $curve with transform '$transform'", ({ curve, transform, region }) => {
  const doc = PdfDocument.create();
  const page = doc.addPage([300, 240]);
  page.setRawContentStream(`q ${transform} 20 20 m ${curve} S Q`);
  page.redact(region);
  const paths = PdfDocument.load(doc.save()).getPage(0).evaluateDisplayList().paths;
  expect(paths.flatMap(path => path.segments).some(segment => segment.kind === "cubic")).toBe(false);
});
