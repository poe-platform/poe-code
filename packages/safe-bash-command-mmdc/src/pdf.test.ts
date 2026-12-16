import assert from "node:assert/strict";
import { it } from "node:test";
import { PdfDocument } from "@poe-code/pdf-ast";
import { renderMermaidPdf, renderMermaidSvg } from "./index.js";

// Mermaid CLI 11.12.0 delegates default PDF sizing to Puppeteer (US Letter)
// and uses the SVG viewport only with --pdfFit. Our viewport has no browser margins.
const source = 'flowchart LR\n A["Start α"] --> B["Finish"]';

it("defaults to Letter paper and retains selectable vector labels", () => {
  const result = renderMermaidPdf(source, { width: 320, height: 160 });
  const document = PdfDocument.load(result.pdf);
  assert.equal(document.pageCount, 1);
  const page = document.getPage(0);
  assert.deepEqual(page.getSize(), { width: 612, height: 792 });
  assert.ok(page.extractText().includes("Start α"));
  assert.ok(page.extractText().includes("Finish"));
  const display = page.getDisplayList();
  assert.ok(display.paths.length > 0);
  assert.equal(display.images.length, 0);
  assert.equal(result.accounting.pixels, 0);
});

it("fits PDF to the viewport and keeps PNG scale out of vector geometry", () => {
  const options = { width: 320, height: 160, pdfFit: true };
  const result = renderMermaidPdf(source, options);
  assert.deepEqual(PdfDocument.load(result.pdf).getPage(0).getSize(), { width: 240, height: 120 });
  assert.ok(Buffer.from(renderMermaidPdf(source, { ...options, scale: 4 }).pdf).equals(result.pdf));
  const svg = renderMermaidSvg(source, options);
  assert.equal(svg.width, 320);
  assert.ok(svg.svg.includes("Start α"));
});

it("paginates a tall viewport on paper and keeps fit mode on one page", () => {
  const paper = PdfDocument.load(renderMermaidPdf(source, { width: 320, height: 1600 }).pdf);
  assert.equal(paper.pageCount, 2);
  for (const page of paper.getPages()) assert.deepEqual(page.getSize(), { width: 612, height: 792 });
  const fit = PdfDocument.load(renderMermaidPdf(source, { width: 320, height: 1600, pdfFit: true }).pdf);
  assert.equal(fit.pageCount, 1);
  assert.equal(fit.getPage(0).height, 1200);
});

it("preserves core families as vector paths and embedded Unicode text", () => {
  for (const [diagram, label] of [
    ['sequenceDiagram\nparticipant A as Client\nparticipant B as Server\nA->>+B: Request\nalt Accepted\nB-->>A: Reply\nend\nNote over A,B: Shared\ndeactivate B', 'Shared'],
    ['classDiagram\nclass Record {\n+String name\n+save()\n}\nRecord <|-- Child', 'Record'],
    ['stateDiagram-v2\n[*] --> Ready\nReady --> [*]', 'Ready'],
    ['erDiagram\nUSER ||--o{ ORDER : places\nUSER {\nstring name PK\n}', 'USER'],
    ['pie\n"One": 2\n"Two": 1', 'One']
  ]) {
    const page = PdfDocument.load(renderMermaidPdf(diagram!, { pdfFit: true }).pdf).getPage(0);
    assert.ok(page.extractText().includes(label!), diagram);
    assert.equal(page.getDisplayList().images.length, 0);
    assert.ok(page.getDisplayList().paths.length > 0);
  }
});

it("observes cancellation during vector scene drawing", async () => {
  const { drawPdfSceneSteps } = await import("./pdf-scene.js");
  const { layoutMermaid, parseMermaid, MermaidBudget } = await import("./index.js");
  const controller = new AbortController();
  const budget = new MermaidBudget(undefined, controller.signal);
  const steps = drawPdfSceneSteps(layoutMermaid(parseMermaid(source)), PdfDocument.create(), budget);
  assert.equal(steps.next().done, false);
  controller.abort();
  assert.throws(() => steps.next(), { code: "E_CANCELLED" });
});
