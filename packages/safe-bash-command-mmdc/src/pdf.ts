import { PdfDocument, cosNumber, dictSet } from "@poe-code/pdf-ast";
import { prepareSceneSteps } from "./command.js";
import { drawPdfSceneSteps } from "./pdf-scene.js";
import { drainWork } from "./work.js";
import type { MermaidPngRenderOptions, MermaidSvgResult, MermaidAccounting } from "./contracts.js";

export interface MermaidPdfRenderOptions extends MermaidPngRenderOptions {
  /** Fit a single page to the viewport instead of paginating on Letter paper. */
  readonly pdfFit?: boolean | undefined;
}

export interface MermaidPdfResult {
  readonly title?: string | undefined;
  readonly description?: string | undefined;
  readonly pdf: Uint8Array;
  readonly width: number;
  readonly height: number;
  readonly family: MermaidSvgResult["family"];
  readonly accounting: MermaidAccounting;
}

export function* renderMermaidPdfSteps(source: string, options?: MermaidPdfRenderOptions): Generator<void, MermaidPdfResult, void> {
  const { scene, budget } = yield* prepareSceneSteps(source, options);
  const document = PdfDocument.create();
  const width = options?.pdfFit ? scene.width * 0.75 : 612;
  const height = options?.pdfFit ? scene.height * 0.75 : 792;
  const paperScale = Math.min(0.75, width / scene.width);
  const scale = Math.min(scene.width / scene.viewBox.width, scene.height / scene.viewBox.height) * paperScale;
  const pages = options?.pdfFit ? 1 : Math.ceil(scene.height * paperScale / height);
  const { ops, resources } = yield* drawPdfSceneSteps(scene, document, budget);
  for (let index = 0; index < pages; index++) {
    yield;
    budget.chargeWork();
    budget.chargeMemoryBytes(512);
    const page = document.addPage([width, height]);
    dictSet(page.dict, "Resources", resources);
    page.setContentAst([{ kind: "graphics-group", ops: [
      { kind: "state-op", operator: "cm", operands: [scale, 0, 0, -scale, -scene.viewBox.x * scale, height * (index + 1) + scene.viewBox.y * scale].map(value => cosNumber(value)) },
      { kind: "path-op", segments: [{ kind: "rect", x: scene.viewBox.x, y: scene.viewBox.y, width: scene.width * paperScale / scale, height: scene.height * paperScale / scale }], paint: "n", clip: "W" },
      ...ops
    ] }]);
  }
  budget.check();
  const pdf = document.save();
  budget.chargeMemoryBytes(pdf.byteLength);
  budget.chargeOutputBytes(pdf.byteLength);
  return { pdf, width, height, title: scene.title, description: scene.description, family: scene.family, accounting: budget.snapshot() };
}

export function renderMermaidPdf(source: string, options?: MermaidPdfRenderOptions): MermaidPdfResult {
  return drainWork(renderMermaidPdfSteps(source, options));
}
