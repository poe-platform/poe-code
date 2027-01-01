import { GeometryBudget, type GeometryOptions } from "./geometry-budget.js";
import { cross, normalize, subtract, type Geometry, type Mesh, type Vec3 } from "./mesh.js";
import { cameraFrame, type Camera } from "./camera.js";
import { triangulateFace } from "./topology.js";
import { export3mf } from "./3mf.js";
import { exportPdf, type PdfOptions } from "./pdf.js";
import { namedColors } from "./named-colors.js";

export interface SvgOptions {
  fill?: boolean;
  fillColor?: string;
  stroke?: boolean;
  strokeColor?: string;
  strokeWidth?: number;
}

export interface ExportOptions extends GeometryOptions {
  format: "stl" | "asciistl" | "off" | "obj" | "svg" | "dxf" | "amf" | "3mf" | "wrl" | "pdf" | "pov";
  title?: string;
  pdf?: PdfOptions;
  svg?: SvgOptions;
  camera?: Camera;
  maxOutputBytes?: number;
}

export function escapeXml(text: string): string {
  return text.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;").replaceAll('"', "&quot;").replaceAll("'", "&apos;");
}

function svgColor(value: string): string {
  if (Object.hasOwn(namedColors, value.toLowerCase()) || value.toLowerCase() === "transparent"
    || value.startsWith("#") && [4,5,7,9].includes(value.length) && [...value.slice(1)].every(c => "0123456789abcdefABCDEF".includes(c))) return value;
  throw new TypeError("SVG color must be a named color or hexadecimal color");
}

function* encode(geometry: Geometry, options: ExportOptions, budget: GeometryBudget): Generator<void, Uint8Array> {
  const maximum = options.maxOutputBytes ?? 128 * 1024 * 1024;
  if (!Number.isSafeInteger(maximum) || maximum < 0) throw new RangeError("maxOutputBytes must be a nonnegative safe integer");
  const textEncoder = new TextEncoder(), parts: Uint8Array[] = []; let total = 0;
  const write = (text: string): void => {
    if (text.length > maximum - total) throw new RangeError("output byte limit exceeded");
    const bytes = textEncoder.encode(text); total += bytes.length;
    if (total > maximum) throw new RangeError("output byte limit exceeded");
    parts.push(bytes);
  };
  if (geometry.dimension === 2) {
    if (options.format === "pdf") return yield* exportPdf(geometry, { ...(options.title !== undefined ? { title: options.title } : {}), ...options.pdf }, maximum, budget);
    if (options.format !== "svg" && options.format !== "dxf") throw new TypeError(`${options.format} export requires 3D geometry`);
    if (options.format === "svg") {
      const style = options.svg ?? {}, strokeWidth = style.strokeWidth ?? 0.35;
      if (!Number.isFinite(strokeWidth) || strokeWidth < 0 || strokeWidth > 999) throw new RangeError("SVG strokeWidth must be between 0 and 999 millimeters");
      const fillColor = svgColor(style.fillColor ?? "white"), strokeColor = svgColor(style.strokeColor ?? "black");
      let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
      for (const contour of geometry.contours) for (const [x, y] of contour) {
        if (budget.step()) yield;
        if (!Number.isFinite(x) || !Number.isFinite(y)) throw new RangeError("non-finite SVG coordinate");
        minX = Math.min(minX, x); minY = Math.min(minY, y); maxX = Math.max(maxX, x); maxY = Math.max(maxY, y);
      }
      if (!Number.isFinite(minX)) { minX = minY = 0; maxX = maxY = 1; }
      const padding = style.stroke === false ? 0 : strokeWidth / 2;
      minX = Math.floor(minX - padding); minY = Math.floor(minY - padding);
      maxX = Math.ceil(maxX + padding); maxY = Math.ceil(maxY + padding);
      write(`<svg xmlns="http://www.w3.org/2000/svg" width="${maxX - minX}mm" height="${maxY - minY}mm" viewBox="${minX} ${-maxY} ${maxX - minX} ${maxY - minY}"><title>${escapeXml(options.title ?? "OpenSCAD Model")}</title><path fill="${style.fill ? fillColor : "none"}" stroke="${style.stroke === false ? "none" : strokeColor}" stroke-width="${strokeWidth}" fill-rule="evenodd" transform="scale(1,-1)" d="`);
      for (const contour of geometry.contours) {
        for (let i = 0; i < contour.length; i++) { if (budget.step()) yield; write(`${i === 0 ? "M" : "L"}${contour[i]![0]} ${contour[i]![1]} `); }
        write("Z ");
      }
      write('"/></svg>\n');
    } else {
      write("0\nSECTION\n2\nENTITIES\n");
      for (const contour of geometry.contours) for (let i = 0; i < contour.length; i++) {
        if (budget.step()) yield;
        const a = contour[i]!, b = contour[(i + 1) % contour.length]!;
        write(`0\nLINE\n8\n0\n10\n${a[0]}\n20\n${a[1]}\n11\n${b[0]}\n21\n${b[1]}\n`);
      }
      write("0\nENDSEC\n0\nEOF\n");
    }
  } else if (options.format === "off" || options.format === "obj") {
    if (options.format === "off") write(`OFF\n${geometry.vertices.length} ${geometry.faces.length} 0\n`);
    for (const point of geometry.vertices) { if (budget.step()) yield; write(`${options.format === "obj" ? "v " : ""}${point.join(" ")}\n`); }
    for (const face of geometry.faces) {
      if (budget.step(face.vertices.length)) yield;
      write(options.format === "off" ? `${face.vertices.length} ${face.vertices.join(" ")}\n` : `f ${face.vertices.map(i => i + 1).join(" ")}\n`);
    }
  } else if (options.format === "svg" || options.format === "dxf" || options.format === "pdf") throw new TypeError(`${options.format} export requires 2D geometry`);
  else {
    const mesh: Mesh = { ...geometry, faces: [] };
    for (const face of geometry.faces) for (const triangle of yield* triangulateFace(geometry, face, budget)) mesh.faces.push(triangle);
    if (options.format === "3mf") return yield* export3mf(mesh, maximum, budget);
    if (options.format === "stl") {
      budget.allocate(mesh.vertices.length, 0);
      const vertices: Vec3[] = [];
      for (const point of mesh.vertices) {
        if (budget.step()) yield;
        const rounded = point.map(Math.fround) as Vec3;
        if (!rounded.every(Number.isFinite)) throw new RangeError("non-finite binary STL coordinate");
        vertices.push(rounded);
      }
      mesh.vertices = vertices;
      let retained = 0;
      for (const face of mesh.faces) {
        if (budget.step()) yield;
        const [a,b,c] = face.vertices.map(index => vertices[index]!) as [Vec3,Vec3,Vec3];
        // Quantization can collapse a valid double-precision triangle. Its
        // facet would have no surface in this format and no valid normal.
        if (cross(subtract(b,a), subtract(c,a)).some(value => value !== 0)) mesh.faces[retained++] = face;
      }
      mesh.faces.length = retained;
      const size = 84 + mesh.faces.length * 50;
      if (size > maximum) throw new RangeError("output byte limit exceeded");
      const output = new Uint8Array(size), view = new DataView(output.buffer);
      output.set(textEncoder.encode("Independent OpenSCAD engine")); view.setUint32(80, mesh.faces.length, true);
      let offset = 84;
      for (const face of mesh.faces) {
        if (budget.step()) yield;
        const points = face.vertices.map(i => mesh.vertices[i]!);
        const normal = normalize(cross(subtract(points[1]!, points[0]!), subtract(points[2]!, points[0]!)));
        for (const point of [normal, ...points]) for (const coordinate of point) { view.setFloat32(offset, coordinate, true); offset += 4; }
        offset += 2;
      }
      return output;
    }
    if (options.format === "asciistl") {
      write("solid OpenSCAD_Model\n");
      for (const face of mesh.faces) {
        if (budget.step()) yield;
        const points = face.vertices.map(i => mesh.vertices[i]!);
        const normal = normalize(cross(subtract(points[1]!, points[0]!), subtract(points[2]!, points[0]!)));
        write(` facet normal ${normal.join(" ")}\n  outer loop\n`);
        for (const point of points) write(`   vertex ${point.join(" ")}\n`);
        write("  endloop\n endfacet\n");
      }
      write("endsolid OpenSCAD_Model\n");
    } else if (options.format === "pov") {
      const vector = (values: readonly number[]): string => {
        if (!values.every(Number.isFinite)) throw new RangeError("non-finite POV coordinate or color");
        return `<${values.join(",")}>`;
      };
      const min: Vec3 = [Infinity, Infinity, Infinity], max: Vec3 = [-Infinity, -Infinity, -Infinity];
      for (const point of mesh.vertices) {
        if (budget.step()) yield;
        for (const axis of [0, 1, 2] as const) {
          if (!Number.isFinite(point[axis])) throw new RangeError("non-finite POV coordinate");
          min[axis] = Math.min(min[axis], point[axis]); max[axis] = Math.max(max[axis], point[axis]);
        }
      }
      const center: Vec3 = mesh.vertices.length ? min.map((value, axis) => value / 2 + max[axis]! / 2) as Vec3 : [0, 0, 0];
      const radius = mesh.vertices.length ? Math.hypot(...subtract(max, min)) / 2 || 1 : 1;
      const direction = normalize([4, -6, 4]);
      const camera = options.camera ?? { eye: center.map((value, axis) => value + direction[axis]! * radius * 4) as Vec3, target: center };
      const frame = cameraFrame(camera), height = camera.height ?? radius * 2.25;
      if (!Number.isFinite(height) || !Number.isFinite(radius)) throw new RangeError("non-finite POV camera extent");
      write("#version 3.7;\nglobal_settings { assumed_gamma 1.0 }\nbackground { color rgb <1,1,1> }\ncamera {\n");
      write(` ${camera.projection === "perspective" ? "perspective" : "orthographic"}\n location ${vector(camera.eye)}\n`);
      if (camera.projection === "perspective") {
        const focal = 0.5 / Math.tan(frame.fieldOfView * Math.PI / 360);
        write(` direction ${vector(frame.forward.map(value => value * focal))}\n up ${vector(frame.up)}\n right ${vector(frame.right)} * image_width/image_height\n`);
      } else {
        const extent = camera.height === undefined ? `${height} * max(1,image_height/image_width)` : String(height);
        write(` direction ${vector(frame.forward)}\n up ${vector(frame.up)} * (${extent})\n right ${vector(frame.right)} * (${extent}) * image_width/image_height\n`);
      }
      write(`}\nlight_source { ${vector(camera.eye)} color rgb <0.8,0.8,0.8> }\n`);
      write(`light_source { ${vector(center.map((value, axis) => value + (frame.up[axis]! - frame.right[axis]!) * radius * 4))} color rgb <0.4,0.4,0.4> }\n`);
      for (const face of mesh.faces) {
        if (budget.step()) yield;
        const color = face.color ? [...face.color.slice(0, 3), 1 - face.color[3]] : face.cut ? [0.615686, 0.796078, 0.317647, 0] : [0.976471, 0.843137, 0.172549, 0];
        write(`polygon { 4, ${[...face.vertices, face.vertices[0]!].map(index => vector(mesh.vertices[index]!)).join(", ")}\n texture { pigment { color rgbf ${vector(color)} } finish { ambient 0.2 diffuse 0.7 } }\n}\n`);
      }
    } else if (options.format === "wrl") {
      write("#VRML V2.0 utf8\n\nShape {\nappearance Appearance { material Material {\nambientIntensity 0.3\ndiffuseColor 0.97647 0.843137 0.172549\nspecularColor 0.2 0.2 0.2\nshininess 0.3\n} }\ngeometry IndexedFaceSet {\ncreaseAngle 0.5\ncoord Coordinate { point [\n");
      for (const point of mesh.vertices) { if (budget.step()) yield; write(`${point.join(" ")},\n`); }
      write("] }\ncoordIndex [\n");
      const colors = new Map<string, number>(); let colored = false;
      for (const face of mesh.faces) {
        if (budget.step()) yield;
        write(`${face.vertices.join(",")},-1\n`);
        const color = face.color ? face.color.slice(0, 3).join(" ") : face.cut ? "0.615686 0.796078 0.317647" : "0.976471 0.843137 0.172549";
        colored ||= face.color !== undefined || face.cut === true;
        if (!colors.has(color)) colors.set(color, colors.size);
      }
      write("]\n");
      if (colored) {
        write("colorPerVertex FALSE\ncolor Color { color [\n");
        for (const color of colors.keys()) { if (budget.step()) yield; write(`${color},\n`); }
        write("] }\ncolorIndex [\n");
        for (const face of mesh.faces) {
          if (budget.step()) yield;
          const color = face.color ? face.color.slice(0, 3).join(" ") : face.cut ? "0.615686 0.796078 0.317647" : "0.976471 0.843137 0.172549";
          write(`${colors.get(color)}\n`);
        }
        write("]\n");
      }
      write("}\n}\n");
    } else {
      write('<?xml version="1.0" encoding="UTF-8"?><amf unit="millimeter" version="1.1"><object id="0"><mesh><vertices>');
      for (const [x, y, z] of mesh.vertices) { if (budget.step()) yield; write(`<vertex><coordinates><x>${x}</x><y>${y}</y><z>${z}</z></coordinates></vertex>`); }
      write("</vertices><volume>");
      for (const face of mesh.faces) { if (budget.step()) yield; write(`<triangle><v1>${face.vertices[0]}</v1><v2>${face.vertices[1]}</v2><v3>${face.vertices[2]}</v3></triangle>`); }
      write("</volume></mesh></object></amf>\n");
    }
  }
  const output = new Uint8Array(total); let offset = 0;
  for (const part of parts) { if (budget.step()) yield; output.set(part, offset); offset += part.length; }
  return output;
}

export async function exportGeometry(geometry: Geometry, options: ExportOptions): Promise<Uint8Array> {
  const budget = new GeometryBudget(options), execution = encode(geometry, options, budget);
  try {
    for (;;) {
      options.signal?.throwIfAborted();
      const step = execution.next();
      if (step.done) return step.value;
      await new Promise<void>(resolve => setTimeout(resolve, 0));
    }
  } finally { execution.return(new Uint8Array()); }
}
