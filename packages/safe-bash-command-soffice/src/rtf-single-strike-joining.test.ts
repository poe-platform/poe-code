import assert from "node:assert/strict";
import {createHash} from "node:crypto";
import {readFileSync} from "node:fs";
import {it} from "node:test";
import {PdfDocument} from "@poe-code/pdf-ast";
import {runSofficeCliSync} from "./index.js";

// Counts recorded from LibreOffice WASM 24.8.8 (converter 2.7.2).
// Glyphs, stroke coverage and excluded PDFs are pristine output controls.
// Matching counts do not establish reference endpoints: command space/wrap
// segmentation and existing outer-edge/layout differences remain separate.
const cases: {
  name: string; input: string; glyphsSha256: string;
  coverage: {properties: string; intervals: number[][]}[];
  referenceCount?: number; pdfSha256?: string;
}[] = JSON.parse(readFileSync(new URL("./fixtures/rtf-single-strike-joining.json", import.meta.url), "utf8"));

for (const fixture of cases) it(`preserves RTF single-strike joining boundaries: ${fixture.name} (sync)`, () => {
  const input = new TextEncoder().encode(fixture.input), original = input.slice();
  const files = new Map([["/input.rtf", input]]);
  const result = runSofficeCliSync(["--headless", "--convert-to", "pdf", "--outdir", "/output", "/input.rtf"], files);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.deepEqual(files.get("/input.rtf"), original);
  const output = files.get("/output/input.pdf")!, pdf = PdfDocument.load(output);
  assert.equal(pdf.pageCount, 1);
  const page = pdf.getPage(0).evaluateDisplayList();
  assert.equal(createHash("sha256").update(JSON.stringify(page.glyphs)).digest("hex"), fixture.glyphsSha256,
    "every glyph property and coordinate stays unchanged");
  if (fixture.referenceCount !== undefined) assert.equal(page.paths.length, fixture.referenceCount);
  if (fixture.pdfSha256) assert.equal(createHash("sha256").update(output).digest("hex"), fixture.pdfSha256,
    "excluded hosts and modes keep their complete PDF bytes");

  // Compare the exact covered intervals independently of overlapping splits.
  const groups = new Map<string, number[][]>();
  for (const {segments, ...properties} of page.paths) {
    assert.equal(segments.length, 2);
    const [start, end] = segments;
    assert.ok(start?.kind === "move" && end?.kind === "line");
    assert.equal(start.y, end.y);
    const key = JSON.stringify({...properties, y: start.y}), intervals = groups.get(key) ?? [];
    intervals.push([start.x, end.x]);
    groups.set(key, intervals);
  }
  const coverage = [...groups].sort(([a], [b]) => a.localeCompare(b)).map(([properties, intervals]) => {
    intervals.sort((a, b) => a[0]! - b[0]!);
    const union: number[][] = [];
    for (const interval of intervals) {
      const previous = union.at(-1);
      if (previous && previous[1]! >= interval[0]!) previous[1] = Math.max(previous[1]!, interval[1]!);
      else union.push([...interval]);
    }
    return {properties, intervals: union};
  });
  assert.deepEqual(coverage, fixture.coverage, "stroke edges, gaps, thickness, color and transforms stay unchanged");
});
