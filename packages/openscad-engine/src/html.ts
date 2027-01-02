import { axisPixels } from "./axes.js";
import { GeometryBudget, type GeometryOptions } from "./geometry-budget.js";
import { cross, normalize, subtract, type Color, type Geometry, type PreviewGeometry, type Vec3 } from "./mesh.js";
import { escapeXml } from "./export.js";
import { displayMeshes, displayBounds, type DisplayMesh } from "./display.js";
import { displayLines } from "./display-lines.js";
import { triangulateFace } from "./topology.js";
import { mountViewer } from "./viewer.js";
import { cameraFrame, type Camera } from "./camera.js";
import { surfaceOrder, type SurfaceOrderNode } from "./csg.js";

export interface HtmlOptions extends GeometryOptions { title?: string; maxOutputBytes?: number; camera?: Camera; lighting?: boolean; edges?: boolean; axes?: boolean; scales?: boolean; axesColor?: Color; color?: Color; cutColor?: Color; contourColor?: Color; highlightColor?: Color; backgroundObjectColor?: Color; background?: Color; backgroundBottom?: Color }

interface ViewerRange { start: number; count: number; kind: DisplayMesh["kind"] | "translucent"; tree?: SurfaceOrderNode[] }

function* vertexData(models: DisplayMesh[], geometry: Geometry | PreviewGeometry, center: Vec3, budget: GeometryBudget, options: HtmlOptions): Generator<void | Uint8Array<ArrayBuffer>, { lineVertices: number; edgeVertices: number; ranges: ViewerRange[] }> {
  const color = options.color ?? [1, 0.67, 0.17, 1], cutColor = options.cutColor ?? (geometry.preview?.thrownTogether ? [157/255,203/255,81/255,1] : undefined);
  const ranges: ViewerRange[] = [];
  let vertices = 0;
  let buffer = new Uint8Array(120 * 512), view = new DataView(buffer.buffer), offset = 0;
  const ordered: (Omit<DisplayMesh, "kind"> & { kind: ViewerRange["kind"]; tree?: SurfaceOrderNode[] })[] = [];
  for (const model of models) {
    if (model.kind !== "main" && !geometry.preview?.thrownTogether) { ordered.push(model); continue; }
    const opaque = [], transparent = [];
    for (const face of model.mesh.faces) {
      if (budget.step()) yield;
      const material = model.kind === "highlight" ? options.highlightColor ?? [1,0.32,0.32,0.5]
        : face.color ?? (model.kind === "background" ? options.backgroundObjectColor ?? [180/255,180/255,180/255,0.5] : (face.cut ? cutColor : undefined) ?? color);
      if (material[3] >= 1) opaque.push(face);
      else if (material[3] > 0) transparent.push({ ...face, color: material });
    }
    if (opaque.length) ordered.push({ mesh: { ...model.mesh, faces: opaque }, kind: model.kind });
    if (transparent.length) {
      const { mesh, nodes } = yield* surfaceOrder({ ...model.mesh, faces: transparent }, budget);
      ordered.push({ mesh, kind: model.kind === "main" ? "translucent" : model.kind, tree: nodes });
    }
  }
  for (const { mesh, kind, tree } of ordered) {
    const start = vertices;
    for (const face of mesh.faces) for (const triangle of yield* triangulateFace(mesh, face, budget)) {
      if (budget.step()) yield;
      const points = triangle.vertices.map(i => mesh.vertices[i]!);
      const normal = normalize(cross(subtract(points[1]!, points[0]!), subtract(points[2]!, points[0]!)));
      const material = kind === "highlight" ? options.highlightColor ?? [1, 0.32, 0.32, 0.5]
        : face.color ?? (kind === "background" ? options.backgroundObjectColor ?? [180/255, 180/255, 180/255, 0.5] : (face.cut ? cutColor : undefined) ?? color);
      vertices += 3;
      for (const point of points) for (const value of [...point.map((value, axis) => value - center[axis]!), ...normal, ...material]) {
        view.setFloat32(offset, value, true); offset += 4;
      }
      if (offset === buffer.length) {
        yield buffer;
        buffer = new Uint8Array(buffer.length); view = new DataView(buffer.buffer); offset = 0;
      }
    }
    ranges.push({ start, count: vertices - start, kind, ...(tree ? { tree: tree.map(node => ({ ...node,
      start: node.start + start, distance: node.distance - node.normal.reduce((sum, value, axis) => sum + value * center[axis]!, 0) })) } : {}) });
  }
  let lineVertices = 0, edgeVertices = 0;
  for (const line of displayLines(geometry, models, options, budget)) {
    if (!line) { yield; continue; }
    if (!line.overlay) edgeVertices += 2;
    for (const point of [line.a, line.b]) {
      for (const value of [...point.map((value, axis) => value - center[axis]!), 0, 0, 1, ...line.color]) {
        view.setFloat32(offset, value, true); offset += 4;
      }
      lineVertices++;
      if (offset === buffer.length) {
        yield buffer;
        buffer = new Uint8Array(buffer.length); view = new DataView(buffer.buffer); offset = 0;
      }
    }
  }
  if (offset) yield buffer.subarray(0, offset);
  return { lineVertices, edgeVertices, ranges };
}

export async function exportHtml(geometry: Geometry | PreviewGeometry, options: HtmlOptions = {}): Promise<string> {
  const budget = new GeometryBudget(options);
  if (options.lighting !== undefined && typeof options.lighting !== "boolean") throw new TypeError("lighting must be a boolean");
  if (options.edges !== undefined && typeof options.edges !== "boolean") throw new TypeError("edges must be a boolean");
  if (options.axes !== undefined && typeof options.axes !== "boolean") throw new TypeError("axes must be a boolean");
  if (options.scales !== undefined && typeof options.scales !== "boolean") throw new TypeError("scales must be a boolean");
  if (options.axes) budget.step(6);
  const color: Color = options.color ?? [1, 0.67, 0.17, 1];
  const background: Color = options.background ?? [0.956, 0.964, 0.977, 1], bottom = options.backgroundBottom ?? background;
  for (const [key, value] of Object.entries({ color, axesColor: options.axesColor, cutColor: options.cutColor, contourColor: options.contourColor, highlightColor: options.highlightColor, backgroundObjectColor: options.backgroundObjectColor, background, backgroundBottom: bottom }))
    if (value && (value.length !== 4 || !value.every(Number.isFinite))) throw new TypeError(`${key} must be finite RGBA`);
  const maximum = options.maxOutputBytes ?? 128 * 1024 * 1024;
  if (!Number.isSafeInteger(maximum) || maximum < 0) throw new RangeError("maxOutputBytes must be a nonnegative safe integer");
  const parts: string[] = [], encoder = new TextEncoder(); let bytes = 0;
  const write = (text: string): void => {
    if (text.length > maximum - bytes) throw new RangeError("output byte limit exceeded");
    bytes += encoder.encode(text).length;
    if (bytes > maximum) throw new RangeError("output byte limit exceeded");
    parts.push(text);
  };
  const title = escapeXml(options.title ?? "OpenSCAD model");
  const conversion = displayMeshes(geometry, budget);
  let models: DisplayMesh[] = [];
  try {
    for (;;) {
      options.signal?.throwIfAborted();
      const next = conversion.next();
      if (next.done) { models = next.value; break; }
      await new Promise<void>(resolve => setTimeout(resolve, 0));
    }
  } finally { conversion.return([]); }
  const bounds = displayBounds(models), nonempty = models.some(model => model.mesh.vertices.length > 0);
  const center: Vec3 = nonempty ? [(bounds.min[0] + bounds.max[0]) / 2, (bounds.min[1] + bounds.max[1]) / 2, (bounds.min[2] + bounds.max[2]) / 2] : [0, 0, 0];
  const radius = nonempty ? Math.hypot(...subtract(bounds.max, bounds.min)) / 2 || 1 : 1;
  const origin = options.camera?.target ?? center;
  const packedBounds = nonempty ? { min: subtract(bounds.min, origin), max: subtract(bounds.max, origin) } : { min: [0, 0, 0], max: [0, 0, 0] };
  const direction: Vec3 = geometry.dimension === 2 ? [0, 0, 1] : normalize([4, -6, 4]);
  const camera: Camera = options.camera ? { ...options.camera, eye: subtract(options.camera.eye, origin), target: subtract(options.camera.target, origin) }
    : { eye: direction.map(value => value * radius * 4) as Vec3, target: [0, 0, 0], up: geometry.dimension === 2 ? [0, 1, 0] : [0, 0, 1] };
  const frame = cameraFrame(camera);
  const view = { target: camera.target, right: frame.right, up: frame.up, eye: frame.forward.map(value => -value), distance: frame.distance,
    height: camera.height, fieldOfView: frame.fieldOfView, perspective: camera.projection === "perspective", custom: options.camera !== undefined };
  write(`<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="color-scheme" content="light"><title>${title}</title><style>
    *{box-sizing:border-box}body{margin:0;background:#f4f6fa;color:#1b2736;font:14px/1.5 system-ui,sans-serif}main{height:100dvh;min-height:420px;display:flex;flex-direction:column}header{padding:22px 28px;background:#fff;border-bottom:1px solid #dce1e9;display:flex;align-items:center;gap:14px}.mark{width:34px;height:34px;background:#ffab2b;border-radius:9px;display:grid;place-items:center;font-size:23px}h1{font-size:18px;margin:0;font-weight:650;overflow-wrap:anywhere}.label{font-size:11px;font-weight:650;letter-spacing:1.3px;color:#667386;text-transform:uppercase}header .badge{margin-left:auto;background:#eef1f6;padding:5px 10px;border-radius:20px;white-space:nowrap;color:#526071}section{flex:1;position:relative;min-height:220px}canvas{width:100%;height:100%;display:block;touch-action:none;outline-offset:-4px}.controls{position:absolute;left:24px;bottom:22px;right:24px;display:flex;gap:6px;flex-wrap:wrap;pointer-events:none}button{pointer-events:auto;border:1px solid #d0d8e3;border-radius:7px;background:#fff;color:#26364a;padding:9px 13px;font:inherit;cursor:pointer;box-shadow:0 2px 4px #192b4408}button:hover{background:#edf1f6}button:focus-visible,canvas:focus-visible{outline:2px solid #2263c4}footer{padding:12px 28px;background:#fff;border-top:1px solid #dce1e9;color:#657286;display:flex;gap:12px;justify-content:space-between;font-size:12px}@media(max-width:540px){header{padding:16px}h1{font-size:16px}.badge{display:none}.controls{left:12px;right:12px;bottom:12px}button{padding:8px 10px;font-size:12px}footer{padding:10px 16px;display:block}footer span:last-child{display:none}}
  </style></head><body><main><header><div class="mark" aria-hidden="true">◇</div><div><div class="label">Model viewer</div><h1>${title}</h1></div><span class="badge">${geometry.dimension}D model · Offline</span></header><section aria-label="Model"><canvas tabindex="0" aria-label="Interactive model. Drag to orbit, scroll to zoom, press R to reset."></canvas><div class="controls"${options.axes ? ' style="left:72px"' : ""}><button id="reset">Reset view</button><button id="projection" aria-pressed="false">Orthographic</button><button id="zoom-in" aria-label="Zoom in">+</button><button id="zoom-out" aria-label="Zoom out">−</button><button id="save-image">Save image</button></div></section><footer><span id="status" role="status">Opening model…</span><span>Single-file OpenSCAD viewer</span></footer></main><script id="model" type="application/json">{"thrownTogether":${geometry.preview?.thrownTogether ?? false},"radius":${radius},"axes":${options.axes ?? false},"scales":${options.scales ?? false},"axesColor":${JSON.stringify(options.axesColor ?? [0,0,0,1])},"origin":${JSON.stringify(origin)},"bounds":${JSON.stringify(packedBounds)},"flat":${geometry.dimension === 2},"lighting":${options.lighting ?? (geometry.preview !== undefined || geometry.dimension === 3)},"view":${JSON.stringify(view)},"background":${JSON.stringify(background.map(n => Math.max(0, Math.min(1, n))))},"backgroundBottom":${JSON.stringify(bottom.map(n => Math.max(0, Math.min(1, n))))},"vertices":[`);
  const execution = vertexData(models, geometry, origin, budget, options);
  let counts = { lineVertices: 0, edgeVertices: 0, ranges: [] as ViewerRange[] };
  const stream = new ReadableStream<BufferSource>({
    async pull(controller) {
      for (;;) {
        options.signal?.throwIfAborted();
        const next = execution.next();
        if (next.done) { counts = next.value; controller.close(); return; }
        if (next.value) { controller.enqueue(next.value); return; }
        await new Promise<void>(resolve => setTimeout(resolve, 0));
      }
    },
    cancel() { execution.return(counts); },
  }).pipeThrough(new CompressionStream("gzip"), options.signal ? { signal: options.signal } : undefined);
  const reader = stream.getReader(); let first = true;
  try {
    for (;;) {
      options.signal?.throwIfAborted();
      const next = await reader.read();
      if (next.done) break;
      // Bound the base64 call's argument count independently of stream chunking.
      for (let offset = 0; offset < next.value.length; offset += 32760) {
        if (!first) write(","); first = false;
        write('"' + btoa(String.fromCharCode(...next.value.subarray(offset, offset + 32760))) + '"');
      }
    }
  } finally {
    await reader.cancel().catch(() => {});
    execution.return(counts);
  }
  write(`],"lineVertices":${counts.lineVertices},"edgeVertices":${counts.edgeVertices},"ranges":${JSON.stringify(counts.ranges)}}</script><script>(${mountViewer.toString()})(${axisPixels.toString()}).catch(() => { document.querySelector("#status").textContent = "Could not open this model."; });</script></body></html>`);
  return parts.join("");
}
