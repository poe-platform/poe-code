import { axisPixels } from "./axes.js";
import { GeometryBudget, type GeometryOptions } from "./geometry-budget.js";
import { cross, dot, normalize, subtract, type Color, type Geometry, type PreviewGeometry, type Mesh, type Vec3 } from "./mesh.js";
import { displayMeshes, displayBounds } from "./display.js";
import { displayLines } from "./display-lines.js";
import { triangulateFace } from "./topology.js";
import { cameraFrame, type Camera } from "./camera.js";
export type { Camera } from "./camera.js";

export interface RenderOptions extends GeometryOptions {
  width?: number;
  height?: number;
  maxPixels?: number;
  camera?: Camera;
  lighting?: boolean;
  edges?: boolean;
  axes?: boolean;
  scales?: boolean;
  axesColor?: Color;
  background?: Color;
  backgroundBottom?: Color;
  color?: Color;
  cutColor?: Color;
  contourColor?: Color;
  highlightColor?: Color;
  backgroundObjectColor?: Color;
}
export interface RenderedImage { width: number; height: number; pixels: Uint8Array }

export function imageDimensions(options: Pick<RenderOptions, "width" | "height" | "maxPixels">): [number, number] {
  const width = options.width ?? 800, height = options.height ?? 600, maximum = options.maxPixels ?? 16_777_216;
  if (![width, height, maximum].every(Number.isSafeInteger) || width <= 0 || height <= 0 || maximum < 0) throw new RangeError("image dimensions and pixel limit must be positive integers");
  if (width * height > maximum) throw new RangeError("image pixel limit exceeded");
  return [width, height];
}

function* rasterize(geometry: Geometry | PreviewGeometry, options: RenderOptions, budget: GeometryBudget): Generator<void, RenderedImage> {
  const [width, height] = imageDimensions(options);
  if (options.lighting !== undefined && typeof options.lighting !== "boolean") throw new TypeError("lighting must be a boolean");
  if (options.edges !== undefined && typeof options.edges !== "boolean") throw new TypeError("edges must be a boolean");
  if (options.axes !== undefined && typeof options.axes !== "boolean") throw new TypeError("axes must be a boolean");
  if (options.scales !== undefined && typeof options.scales !== "boolean") throw new TypeError("scales must be a boolean");
  const pixels = new Uint8Array(width * height * 4), depth = new Float64Array(width * height);
  depth.fill(Infinity);
  const background = options.background ?? [0.97, 0.975, 0.985, 1];
  const bottom = options.backgroundBottom ?? background;
  for (const [key, value] of Object.entries({ background, backgroundBottom: bottom, axesColor: options.axesColor, color: options.color, cutColor: options.cutColor, contourColor: options.contourColor, highlightColor: options.highlightColor, backgroundObjectColor: options.backgroundObjectColor }))
    if (value && (value.length !== 4 || !value.every(Number.isFinite))) throw new TypeError(`${key} must be finite RGBA`);
  for (let i = 0; i < width * height; i++) {
    if (budget.step()) yield;
    const t = (Math.floor(i / width) + 0.5) / height;
    for (let component = 0; component < 4; component++) {
      const a = Math.max(0, Math.min(1, background[component]!)), b = Math.max(0, Math.min(1, bottom[component]!));
      pixels[i * 4 + component] = Math.round((a * (1 - t) + b * t) * 255);
    }
  }
  const display = yield* displayMeshes(geometry, budget), bounds = displayBounds(display);
  const models: { mesh: Mesh; pass: "main" | "background-back" | "background-front" | "highlight-back" | "highlight-front" }[] = [];
  for (const { mesh, kind } of display) {
    if (kind === "main") models.push({ mesh, pass: "main" });
    else if (geometry.preview?.thrownTogether) models.push({ mesh, pass: kind === "background" ? "background-front" : "highlight-front" });
    else if (kind === "background") models.push({ mesh, pass: "background-back" }, { mesh, pass: "background-front" });
    else models.push({ mesh, pass: "highlight-back" }, { mesh, pass: "highlight-front" });
  }
  const empty = models.every(model => !model.mesh.faces.length);
  if (empty && !options.axes) return { width, height, pixels };
  const center: Vec3 = empty ? [0,0,0] : [(bounds.min[0] + bounds.max[0]) / 2, (bounds.min[1] + bounds.max[1]) / 2, (bounds.min[2] + bounds.max[2]) / 2];
  const radius = empty ? 1 : Math.hypot(...subtract(bounds.max, bounds.min)) / 2 || 1;
  const direction: Vec3 = geometry.dimension === 2 ? [0, 0, 1] : normalize([4, -6, 4]);
  const camera = options.camera ?? { eye: center.map((n, i) => n + direction[i]! * radius * 4) as Vec3, target: center, up: geometry.dimension === 2 ? [0, 1, 0] as Vec3 : [0, 0, 1] as Vec3 };
  const { forward, right, up, fieldOfView, distance } = cameraFrame(camera);
  const viewHeight = camera.height ?? radius * 2.25 * Math.max(1, height / width);
  if (!Number.isFinite(viewHeight) || viewHeight <= 0) throw new RangeError("invalid camera height or field of view");
  const perspective = camera.projection === "perspective", focal = height / (2 * Math.tan(fieldOfView * Math.PI / 360));
  const near = Math.max(Math.min(radius, distance) * 1e-6, Number.MIN_VALUE), light = normalize(right.map((n, i) => -n + up[i]! - forward[i]!) as Vec3);
  const screen = (p: Vec3): Vec3 => {
    const scale = perspective ? focal / p[2] : height / viewHeight;
    return [width / 2 + p[0] * scale, height / 2 - p[1] * scale, perspective ? 1 / p[2] : p[2]];
  };
  const edge = (a: Vec3, b: Vec3, x: number, y: number): number => (b[0] - a[0]) * (y - a[1]) - (b[1] - a[1]) * (x - a[0]);
  for (const { mesh, pass } of models) {
    if (pass !== "main" && budget.step(width * height)) yield;
    const base = pass === "main" ? pixels : pixels.slice();
    const translucent = new Map<number, { distance: number; color: Color }[]>();
    const view: Vec3[] = [];
    for (const point of mesh.vertices) {
      if (budget.step()) yield;
      const relative = subtract(point, camera.eye);
      view.push([dot(relative, right), dot(relative, up), dot(relative, forward)]);
    }
    for (const face of mesh.faces) {
      const triangles = yield* triangulateFace(mesh, face, budget);
      for (const triangle of triangles) {
        if (budget.step()) yield;
        const indices = triangle.vertices, normal = normalize(cross(subtract(mesh.vertices[indices[1]!]!, mesh.vertices[indices[0]!]!), subtract(mesh.vertices[indices[2]!]!, mesh.vertices[indices[0]!]!)));
        const facing = dot(normal, perspective ? subtract(camera.eye, mesh.vertices[indices[0]!]!) : forward.map(n => -n) as Vec3);
        if (!geometry.preview?.thrownTogether && (pass.endsWith("-back") && facing >= 0 || pass.endsWith("-front") && facing <= 0)) continue;
        const windingError = geometry.preview?.thrownTogether && pass === "main" && facing < 0;
        const shade = windingError ? 1 : (options.lighting ?? (geometry.preview !== undefined || geometry.dimension === 3)) ? 0.2 + Math.abs(dot(normal, light)) : 1;
        const color: Color = windingError ? [1,0,1,1] : pass.startsWith("highlight") ? options.highlightColor ?? [1, 0.32, 0.32, 0.5]
          : face.color ?? (pass.startsWith("background") ? options.backgroundObjectColor ?? [180/255, 180/255, 180/255, 0.5]
            : (face.cut ? options.cutColor ?? (geometry.preview?.thrownTogether ? [157/255,203/255,81/255,1] : undefined) : undefined) ?? options.color ?? [1, 0.67, 0.17, 1]);
        if (color.length !== 4 || !color.every(Number.isFinite)) throw new TypeError("color must be finite RGBA");
        const opacity = Math.max(0, Math.min(1, color[3]));
        if (!opacity) continue;
        const shaded = [...[0, 1, 2].map(i => Math.max(0, Math.min(1, color[i]! * shade))), opacity] as Color;
        const clipped: Vec3[] = [];
        for (let i = 0; i < 3; i++) {
          const a = view[indices[i]!]!, b = view[indices[(i + 1) % 3]!]!;
          if (a[2] >= near) clipped.push(a);
          if ((a[2] >= near) !== (b[2] >= near)) {
            const t = (near - a[2]) / (b[2] - a[2]);
            clipped.push([a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, near]);
          }
        }
        for (let index = 1; index + 1 < clipped.length; index++) {
          const a = screen(clipped[0]!), b = screen(clipped[index]!), c = screen(clipped[index + 1]!);
          const area = edge(a, b, c[0], c[1]);
          if (!Number.isFinite(area) || area === 0) continue;
          const x0 = Math.max(0, Math.floor(Math.min(a[0], b[0], c[0]))), x1 = Math.min(width - 1, Math.ceil(Math.max(a[0], b[0], c[0])));
          const y0 = Math.max(0, Math.floor(Math.min(a[1], b[1], c[1]))), y1 = Math.min(height - 1, Math.ceil(Math.max(a[1], b[1], c[1])));
          const sides: [Vec3, Vec3][] = [[a,b], [b,c], [c,a]];
          for (let y = y0; y <= y1; y++) {
            if (budget.step(3)) yield;
            let left = Infinity, right = -Infinity;
            const row = y + 0.5;
            for (const [p, q] of sides) {
              if (row < Math.min(p[1], q[1]) || row > Math.max(p[1], q[1])) continue;
              if (p[1] === q[1]) {
                left = Math.min(left, p[0], q[0]); right = Math.max(right, p[0], q[0]);
              } else {
                const x = p[0] + (row - p[1]) / (q[1] - p[1]) * (q[0] - p[0]);
                left = Math.min(left, x); right = Math.max(right, x);
              }
            }
            // Keep a one-pixel margin for rounded intersections. The original
            // barycentric test still decides coverage and interpolates depth.
            const start = Math.max(x0, Math.floor(left) - 1), end = Math.min(x1, Math.ceil(right) + 1);
            for (let x = start; x <= end; x++) {
              if (budget.step()) yield;
              const u = edge(b, c, x + 0.5, y + 0.5) / area, v = edge(c, a, x + 0.5, y + 0.5) / area, w = 1 - u - v;
              if (u < 0 || v < 0 || w < 0) continue;
              const z = u * a[2] + v * b[2] + w * c[2], distance = perspective ? 1 / z : z;
              const pixel = y * width + x;
              if (pass.startsWith("highlight") ? distance > depth[pixel]! + radius * 1e-9 : geometry.preview?.thrownTogether ? distance > depth[pixel]! : distance >= depth[pixel]!) continue;
              if ((pass === "main" || geometry.preview?.thrownTogether) && opacity < 1) {
                budget.allocate(1, 0);
                let samples = translucent.get(pixel);
                if (!samples) translucent.set(pixel, samples = []);
                samples.push({ distance, color: shaded });
                continue;
              }
              depth[pixel] = distance;
              const alpha = Math.max(0, Math.min(1, color[3])), oldAlpha = base[pixel * 4 + 3]! / 255, outAlpha = alpha + oldAlpha * (1 - alpha);
              for (let component = 0; component < 3; component++) pixels[pixel * 4 + component] = outAlpha === 0 ? 0 : Math.round((Math.max(0, Math.min(1, color[component]! * shade)) * 255 * alpha + base[pixel * 4 + component]! * oldAlpha * (1 - alpha)) / outAlpha);
              pixels[pixel * 4 + 3] = Math.round(outAlpha * 255);
            }
          }
        }
      }
    }
    // Resolve main-model transparency only after its opaque depth is known.
    // Per-pixel depth ordering also handles overlapping and interleaved shells.
    for (const [pixel, samples] of translucent) {
      if (budget.step(samples.length * Math.max(1, Math.ceil(Math.log2(samples.length))))) yield;
      samples.sort((a, b) => b.distance - a.distance);
      let alpha = pixels[pixel * 4 + 3]! / 255;
      const rgb = [0, 1, 2].map(i => pixels[pixel * 4 + i]! / 255 * alpha);
      let previous = Infinity;
      for (const sample of samples) {
        if (budget.step()) yield;
        if (sample.distance >= depth[pixel]!) continue;
        // Adjacent triangles can both cover a shared edge after projection.
        if (Math.abs(sample.distance - previous) <= Number.EPSILON * Math.max(1, Math.abs(sample.distance)) * 16) continue;
        previous = sample.distance;
        const a = sample.color[3];
        for (const i of [0, 1, 2]) rgb[i] = sample.color[i]! * a + rgb[i]! * (1 - a);
        alpha = a + alpha * (1 - a);
      }
      if (previous === Infinity) continue;
      depth[pixel] = previous;
      for (const i of [0, 1, 2]) pixels[pixel * 4 + i] = Math.round(rgb[i]! / alpha * 255);
      pixels[pixel * 4 + 3] = Math.round(alpha * 255);
    }
  }
  if (options.edges || geometry.dimension === 2 && options.contourColor) {
    const covered = new Map<number, { color: Color; distance: number }>();
    for (const line of displayLines(geometry, display, options, budget)) {
      if (!line) { yield; continue; }
      const points = [line.a, line.b].map(point => {
        const relative = subtract(point, camera.eye);
        return [dot(relative, right), dot(relative, up), dot(relative, forward)] as Vec3;
      });
      let [a, b] = points as [Vec3, Vec3];
      if (a[2] < near && b[2] < near) continue;
      if ((a[2] < near) !== (b[2] < near)) {
        const t = (near - a[2]) / (b[2] - a[2]);
        const clipped: Vec3 = [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, near];
        if (a[2] < near) a = clipped; else b = clipped;
      }
      a = screen(a); b = screen(b);
      const dx = b[0] - a[0], dy = b[1] - a[1];
      if (![...a, ...b, dx, dy].every(Number.isFinite)) continue;
      const major = Math.abs(dx) >= Math.abs(dy) ? 0 : 1, minor = 1 - major;
      const start = Math.max(0, Math.floor(Math.min(a[major]!, b[major]!) - 1));
      const end = Math.min((major === 0 ? width : height) - 1, Math.ceil(Math.max(a[major]!, b[major]!) + 1));
      for (let along = start; along <= end; along++) {
        if (budget.step()) yield;
        const t = a[major] === b[major] ? 0 : Math.max(0, Math.min(1, (along + 0.5 - a[major]!) / (b[major]! - a[major]!)));
        const middle = a[minor]! + (b[minor]! - a[minor]!) * t;
        for (let across = Math.max(0, Math.floor(middle - 1.5)); across <= Math.min((minor === 0 ? width : height) - 1, Math.ceil(middle + 1.5)); across++) {
          if (budget.step()) yield;
          const x = major === 0 ? along : across, y = major === 0 ? across : along;
          if (along + 0.5 < Math.min(a[major]!, b[major]!) || along + 0.5 >= Math.max(a[major]!, b[major]!) || Math.abs(across + 0.5 - middle) >= 1) continue;
          const pixel = y * width + x, z = a[2] + (b[2] - a[2]) * t, distance = line.overlay ? -Infinity : perspective ? 1 / z : z;
          if (!line.overlay && depth[pixel] === Infinity) continue;
          // A pixel-wide bias keeps the edge on its own sloping surface.
          const bias = line.overlay ? 0 : perspective ? distance / focal : viewHeight / height;
          if (distance > depth[pixel]! + bias || distance > (covered.get(pixel)?.distance ?? Infinity) + bias) continue;
          covered.set(pixel, { color: line.color, distance });
        }
      }
    }
    for (const [pixel, { color }] of covered) {
      if (budget.step()) yield;
      const alpha = Math.max(0, Math.min(1, color[3])), oldAlpha = pixels[pixel * 4 + 3]! / 255, outAlpha = alpha + oldAlpha * (1 - alpha);
      for (let component = 0; component < 3; component++) pixels[pixel * 4 + component] = outAlpha === 0 ? 0 : Math.round((Math.max(0, Math.min(1, color[component]!)) * 255 * alpha + pixels[pixel * 4 + component]! * oldAlpha * (1 - alpha)) / outAlpha);
      pixels[pixel * 4 + 3] = Math.round(outAlpha * 255);
    }
  }
  if (options.axes) for (const [x,y,z,r,g,b,alpha] of axisPixels({scales:options.scales,color:options.axesColor,width,height,right,up,eye:forward.map(n=>-n),target:camera.target,distance,span:viewHeight/2,near,far:distance*100,perspective,fieldOfView})) {
    if (budget.step()) yield;
    const pixel = y*width+x;
    if (z !== 0 && z > depth[pixel]!) continue;
    const a = Math.max(0,Math.min(1,alpha)), oldAlpha = pixels[pixel*4+3]!/255, outAlpha = a+oldAlpha*(1-a);
    for (const [component,value] of [r,g,b].entries()) pixels[pixel*4+component] = outAlpha === 0 ? 0
      : Math.round((Math.max(0,Math.min(1,value))*255*a + pixels[pixel*4+component]!*oldAlpha*(1-a))/outAlpha);
    pixels[pixel*4+3] = Math.round(outAlpha*255);
  }
  return { width, height, pixels };
}

export async function renderImage(geometry: Geometry | PreviewGeometry, options: RenderOptions = {}): Promise<RenderedImage> {
  const budget = new GeometryBudget(options), execution = rasterize(geometry, options, budget);
  try {
    for (;;) {
      options.signal?.throwIfAborted();
      const step = execution.next();
      if (step.done) return step.value;
      await new Promise<void>(resolve => setTimeout(resolve, 0));
    }
  } finally { execution.return({ width: 0, height: 0, pixels: new Uint8Array() }); }
}
