import { uiFont } from "./theme.js";
import { layoutRadar } from "./layout/radar.js";
import { layoutInfo } from "./layout/info.js";
import { layoutPacket } from "./layout/packet.js";
import { layoutKanban } from "./layout/kanban.js";
import { layoutTreemap } from "./layout/treemap.js";
import { layoutChart } from "./layout/charts.js";
import { layoutBlock } from "./layout/block.js";
import { layoutGantt } from "./layout/gantt.js";
import { measureLineWidth } from "./text.js";
import { drainWork } from "./work.js";
import { layoutGraphDocumentSteps } from "./layout/graph.js";
import { layoutSequenceDocumentSteps } from "./layout/sequence.js";
import { layoutPie } from "./layout/pie.js";
import {
  MermaidError,
  type MermaidDocument,
  type MermaidLayoutOptions,
  type MermaidScene
} from "./contracts.js";




export function* layoutMermaidSteps(
  document: MermaidDocument,
  options?: MermaidLayoutOptions
): Generator<void, MermaidScene, void> {
  yield;

  let work = 0;

  for (const dimension of ["width", "height"] as const) {
    if (++work % 256 === 0) yield;

    const value = options?.[dimension];
    if (value !== undefined && (!Number.isSafeInteger(value) || value <= 0)) {
      throw new MermaidError("E_ARGUMENT", `Viewport ${dimension} must be a positive integer`);
    }
  }
  if (document.weights) {
    let max = 0;
    for (const value of document.weights) { yield; options?.budget?.chargeWork(); max = Math.max(max, value); }
    document = { ...document, edges: document.edges.map((edge, index) => ({ ...edge, style: { ...edge.style, strokeWidth: 24 * document.weights![index]! / max } })) };
  }
  let scene = document.family === "info" ? layoutInfo(document, options) : document.treemap ? (yield* layoutTreemap(document, options)) : document.radar ? (yield* layoutRadar(document, options)) : document.packet ? (yield* layoutPacket(document, options)) : document.family === "kanban" ? (yield* layoutKanban(document, options)) : document.chart ? (yield* layoutChart(document, options)) : document.block ? (yield* layoutBlock(document, options)) : document.family === "gantt" ? (yield* layoutGantt(document, options)) : document.family === "pie" ? layoutPie(document, options) : document.family === "sequence"
    ? (yield* layoutSequenceDocumentSteps(document, options))
    : (yield* layoutGraphDocumentSteps(document, options));
  if (document.title && document.family !== "pie" && document.family !== "info") {
    const textWidth = measureLineWidth(document.title, 16, uiFont(scene.theme), 600);
    const width = Math.max(scene.width, textWidth + scene.padding * 2);
    const height = scene.height + 24 + scene.padding;
    scene = { ...scene, width, height, viewBox: { ...scene.viewBox, width, height }, naturalBounds: { width, height },
      nodes: [...scene.nodes, { id: "mmdc_title", shape: "rect", x: scene.padding, y: scene.height,
        width: width - scene.padding * 2, height: 24, rx: 0, fill: "transparent",
        stroke: "transparent", strokeWidth: 0, shadow: false, dividers: [], badges: [],
        lines: [{ text: document.title, width: textWidth, x: width / 2, y: scene.height + 18,
          color: scene.theme.text, fontSize: 16, fontWeight: 600, fontFamily: uiFont(scene.theme), align: "center" }] }] };
  }
  const width = options?.width ?? (options?.height === undefined
    ? scene.width : Math.max(1, Math.round(options.height * scene.width / scene.height)));
  const height = options?.height ?? (options?.width === undefined
    ? scene.height : Math.max(1, Math.round(options.width * scene.height / scene.width)));
  return { ...scene, width, height };
}

export function layoutMermaid(document: MermaidDocument, options?: MermaidLayoutOptions): MermaidScene {
  return drainWork(layoutMermaidSteps(document, options));
}
