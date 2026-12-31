import { GeometryBudget, type GeometryOptions } from "./geometry-budget.js";
import { cross, meshBounds, normalize, subtract, type Geometry } from "./mesh.js";
import { escapeXml } from "./export.js";
import { triangulateRegion } from "./triangulate.js";
import { triangulateFace } from "./topology.js";
import { mountViewer } from "./viewer.js";

export interface HtmlOptions extends GeometryOptions { title?: string; maxOutputBytes?: number }

function* documentHtml(geometry: Geometry, options: HtmlOptions, budget: GeometryBudget): Generator<void, string> {
  const maximum = options.maxOutputBytes ?? 128 * 1024 * 1024;
  if (!Number.isSafeInteger(maximum) || maximum < 0) throw new RangeError("maxOutputBytes must be a nonnegative safe integer");
  const parts: string[] = [], encoder = new TextEncoder(); let bytes = 0;
  const write = (text: string): void => {
    if (text.length > maximum - bytes) throw new RangeError("output byte limit exceeded");
    bytes += encoder.encode(text).length;
    if (bytes > maximum) throw new RangeError("output byte limit exceeded");
    parts.push(text);
  };
  const title = escapeXml(options.title ?? "OpenSCAD model"), mesh = geometry.dimension === 2 ? yield* triangulateRegion(geometry, budget) : geometry;
  const bounds = meshBounds(mesh), center = mesh.vertices.length ? bounds.min.map((n, i) => (n + bounds.max[i]!) / 2) : [0, 0, 0];
  const radius = mesh.vertices.length ? Math.hypot(...subtract(bounds.max, bounds.min)) / 2 || 1 : 1;
  write(`<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="color-scheme" content="light"><title>${title}</title><style>
    *{box-sizing:border-box}body{margin:0;background:#f4f6fa;color:#1b2736;font:14px/1.5 system-ui,sans-serif}main{height:100dvh;min-height:420px;display:flex;flex-direction:column}header{padding:22px 28px;background:#fff;border-bottom:1px solid #dce1e9;display:flex;align-items:center;gap:14px}.mark{width:34px;height:34px;background:#ffab2b;border-radius:9px;display:grid;place-items:center;font-size:23px}h1{font-size:18px;margin:0;font-weight:650;overflow-wrap:anywhere}.label{font-size:11px;font-weight:650;letter-spacing:1.3px;color:#667386;text-transform:uppercase}header .badge{margin-left:auto;background:#eef1f6;padding:5px 10px;border-radius:20px;white-space:nowrap;color:#526071}section{flex:1;position:relative;min-height:220px}canvas{width:100%;height:100%;display:block;touch-action:none;outline-offset:-4px}.controls{position:absolute;left:24px;bottom:22px;right:24px;display:flex;gap:6px;flex-wrap:wrap;pointer-events:none}button{pointer-events:auto;border:1px solid #d0d8e3;border-radius:7px;background:#fff;color:#26364a;padding:9px 13px;font:inherit;cursor:pointer;box-shadow:0 2px 4px #192b4408}button:hover{background:#edf1f6}button:focus-visible,canvas:focus-visible{outline:2px solid #2263c4}footer{padding:12px 28px;background:#fff;border-top:1px solid #dce1e9;color:#657286;display:flex;gap:12px;justify-content:space-between;font-size:12px}@media(max-width:540px){header{padding:16px}h1{font-size:16px}.badge{display:none}.controls{left:12px;right:12px;bottom:12px}button{padding:8px 10px;font-size:12px}footer{padding:10px 16px;display:block}footer span:last-child{display:none}}
  </style></head><body><main><header><div class="mark" aria-hidden="true">◇</div><div><div class="label">Model viewer</div><h1>${title}</h1></div><span class="badge">${geometry.dimension}D model · Offline</span></header><section aria-label="Model"><canvas tabindex="0" aria-label="Interactive model. Drag to orbit, scroll to zoom, press R to reset."></canvas><div class="controls"><button id="reset">Reset view</button><button id="projection" aria-pressed="false">Orthographic</button><button id="zoom-in" aria-label="Zoom in">+</button><button id="zoom-out" aria-label="Zoom out">−</button><button id="save-image">Save image</button></div></section><footer><span id="status" role="status">Opening model…</span><span>Single-file OpenSCAD viewer</span></footer></main><script id="model" type="application/json">{"radius":${radius},"flat":${geometry.dimension === 2},"vertices":"`);
  const buffer = new ArrayBuffer(120), view = new DataView(buffer), encoded = new Uint8Array(buffer);
  for (const face of mesh.faces) for (const triangle of yield* triangulateFace(mesh, face, budget)) {
    if (budget.step()) yield;
    const points = triangle.vertices.map(i => mesh.vertices[i]!);
    const normal = normalize(cross(subtract(points[1]!, points[0]!), subtract(points[2]!, points[0]!)));
    let offset = 0;
    for (const point of points) for (const value of [...point.map((value, axis) => value - center[axis]!), ...normal, ...(face.color ?? [1, 0.67, 0.17, 1])]) {
      view.setFloat32(offset, value, true); offset += 4;
    }
    // Each triangle occupies 120 bytes, so its base64 has no padding.
    write(btoa(String.fromCharCode(...encoded)));
  }
  write(`"}</script><script>(${mountViewer.toString()})();</script></body></html>`);
  return parts.join("");
}

export async function exportHtml(geometry: Geometry, options: HtmlOptions = {}): Promise<string> {
  const budget = new GeometryBudget(options), execution = documentHtml(geometry, options, budget);
  try {
    for (;;) {
      options.signal?.throwIfAborted();
      const step = execution.next();
      if (step.done) return step.value;
      await new Promise<void>(resolve => setTimeout(resolve, 0));
    }
  } finally { execution.return(""); }
}
