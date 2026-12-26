import { graphOutputSize, renderSvg, type GraphLayout } from "@poe-code/graphviz-ast";
import { parseXml, type XmlElement } from "@poe-code/xml-ast";
import { Color } from "@kurkle/color";
import { drawing } from "./structured-output.js";
import { vectorLines } from "./vector-output.js";

/** Graphviz's POV-Ray 3.6 scene: swept outlines, shallow fills and foreground text. */
export function pov(
  graph: GraphLayout,
  maxOutputBytes: number,
  checkBudget?: () => void,
  reserve?: (bytes: number) => void
): string {
  const lines = vectorLines(maxOutputBytes, checkBudget);
  lines.push(
    "#version 3.6;",
    "global_settings { assumed_gamma 1.0 }",
    "#default { finish { ambient 0.1 diffuse 0.9 } }",
    '#include "colors.inc"',
    '#include "textures.inc"',
    '#include "shapes.inc"',
    "#declare black = Black;",
    "#declare white = White;",
    "//*** begin_graph"
  );
  const f = (value: number) => {
    if (!Number.isFinite(value)) throw new RangeError("POV coordinate limit exceeded");
    return value.toFixed(3);
  };
  const vector = (x: number, y: number, z: number) => `<${f(x)}, ${f(y)}, ${f(z)}>`;
  const dpi = Number(graph.attributes.dpi ?? graph.attributes.resolution ?? 72);
  const scale = graphOutputSize(graph).scale * (Number.isFinite(dpi) && dpi > 0 ? dpi / 72 : 1);
  const x = (graph.width * scale) / 2,
    y = (graph.height * scale) / 2;
  lines.push(
    `camera { location ${vector(x, y, -500)}`,
    `look_at ${vector(x, y, 0)}`,
    "right x * image_width / image_height",
    `angle ${f(Math.max(0.001, ((Math.atan(Math.max(x, y) / 500) * 360) / Math.PI) * 1.2))}`,
    "}",
    "//sky",
    "plane { <0, 1, 0>, 1 hollow",
    "texture { pigment { bozo turbulence 0.95",
    "color_map {",
    "[0.00 rgb <0.05, 0.20, 0.50>]",
    "[0.50 rgb <0.05, 0.20, 0.50>]",
    "[0.75 rgb <1.00, 1.00, 1.00>]",
    "[0.75 rgb <0.25, 0.25, 0.25>]",
    "[1.00 rgb <0.50, 0.50, 0.50>]",
    "}",
    "scale <1.00, 1.00, 1.50> * 2.50",
    "} finish { ambient 1 diffuse 0 } }",
    "scale 10000",
    "}",
    "//mist",
    "fog { fog_type 2 distance 50 color rgb <1, 1, 1> * 0.75",
    "fog_offset 0.10 fog_alt 1.50 turbulence 1.75 }",
    "//gnd",
    "plane { <0, 1, 0>, 0",
    "texture { pigment { color rgb <0.25, 0.45, 0> }",
    "normal { bumps 0.75 scale 0.01 } finish { phong 0.10 } }",
    "}",
    "light_source { <1500,3000,-2500> color White }",
    "//*** begin_page"
  );
  // The caller admits the SVG string. Its tree and drawing operations coexist.
  const svg = renderSvg(graph, undefined, checkBudget);
  reserve?.(svg.length * 64);
  const root = parseXml(svg);
  const pigment = (value: string, transmit = 0) => {
    const parsed = new Color(value === "none" ? "transparent" : value);
    if (!parsed.valid) throw new SyntaxError(`invalid color: ${value}`);
    const { r, g, b, a } = parsed.rgb;
    const names: Record<string, string> = {
      "0,0,0": "black",
      "255,255,255": "white",
      "255,0,0": "Red",
      "0,255,0": "Green",
      "0,0,255": "Blue"
    };
    // Graphviz's POV device uses byte / 256 for colors outside its named palette.
    const color = names[`${r},${g},${b}`] ?? `rgb${vector(r / 256, g / 256, b / 256)}`;
    lines.push(`pigment { color ${color} transmit ${f(1 - a * (1 - transmit))} }`);
  };
  const transform = (z: number) => {
    lines.push(
      `scale ${vector(scale, scale, 1)}`,
      `rotate ${vector(0, 0, 0)}`,
      `translate${vector(0, 0, z)}`
    );
  };
  const escape = (character: string) => {
    if (character === '"' || character === "\\") return "\\" + character;
    if (character === "\n") return "\\n";
    if (character === "\r") return "\\r";
    if (character === "\t") return "\\t";
    return character.codePointAt(0)! < 32 ? " " : character;
  };
  let layer = 0;
  const visit = (element: XmlElement, active = false, depth = layer) => {
    checkBudget?.();
    const kind = element.attributes.find((attribute) => attribute.name === "class")?.value;
    if (kind === "cluster") {
      layer -= 2;
      depth = layer;
      active = true;
    } else if (kind === "node" || kind === "edge") {
      depth = layer - (kind === "edge" ? 5 : 0);
      active = true;
    }
    let pen = "black",
      fill = "black",
      thickness = 1,
      size = 14,
      font = "timrom.ttf";
    // The POV device supplies sky/ground, rather than SVG's page rectangle.
    for (const operation of active || element.name === "text"
      ? drawing(element, graph.height, false)
      : []) {
      const op = operation.op;
      if (op === "c") pen = operation.color as string;
      else if (op === "C") fill = operation.color as string;
      else if (op === "S") {
        const style = operation.style as string;
        if (style.startsWith("setlinewidth(")) thickness = Number(style.slice(13, -1));
      } else if (op === "F") {
        size = operation.size as number;
        const face = (operation.face as string).split(",")[0]!.trim();
        font = face.endsWith(".ttf") ? face : "timrom.ttf";
      } else if (op === "T") {
        if (!operation.text) continue;
        const [tx, ty] = operation.pt as number[];
        const anchor = element.attributes.find(
          (attribute) => attribute.name === "text-anchor"
        )?.value;
        const width = operation.width as number;
        const left = tx! - (anchor === "start" ? 0 : anchor === "end" ? width : width / 2);
        lines.push("text {");
        lines.write('ttf "');
        lines.write(font, escape);
        lines.push('",');
        lines.write('"');
        lines.write(operation.text as string, escape);
        lines.push('", 0.250, 0.000');
        lines.push(
          "no_shadow",
          `scale ${f(size * scale)}`,
          `rotate ${vector(0, 0, 0)}`,
          `translate${vector(left * scale, ty! * scale, depth - 9)}`
        );
        pigment(pen);
        lines.push("}");
      } else if (op === "e" || op === "E") {
        const [cx, cy, rx, ry] = operation.rect as number[];
        if (rx! <= 0 || ry! <= 0) continue;
        if (pen !== "none" && pen !== "transparent" && thickness > 0) {
          lines.push(
            `torus { 1.000, ${f((thickness / (rx! + ry!) / 2) * 5)}`,
            `scale ${vector(rx! * scale, ((rx! + ry!) / 4) * scale, ry! * scale)}`,
            `rotate ${vector(90, 0, 0)}`,
            `translate${vector(cx! * scale, cy! * scale, depth - 6)}`
          );
          pigment(pen);
          lines.push("}");
        }
        if (op === "E" && fill !== "transparent") {
          lines.push(
            `sphere {${vector(0, 0, 0)}, 1.0`,
            `scale ${vector(rx! * scale, ry! * scale, 1)}`,
            `rotate ${vector(0, 0, 0)}`,
            `translate${vector(cx! * scale, cy! * scale, depth - 6)}`
          );
          pigment(fill);
          lines.push("}");
        }
      } else if (["p", "P", "L", "b", "B"].includes(op)) {
        const vertices = operation.points as number[][];
        if (vertices.length < 2) continue;
        const curve = op === "b" || op === "B",
          closed = op === "p" || op === "P";
        const count = vertices.length + (curve ? 2 : closed ? 1 : 0);
        const z = depth - (closed ? 4 : 6);
        if (pen !== "none" && pen !== "transparent" && thickness > 0) {
          lines.push("sphere_sweep {", curve ? "b_spline" : "linear_spline", `${count},`);
          const point = (p: number[]) => lines.push(`${vector(p[0]!, p[1]!, 0)}, ${f(thickness)}`);
          if (curve) point(vertices[0]!);
          for (const vertex of vertices) point(vertex);
          if (closed) point(vertices[0]!);
          if (curve) point(vertices.at(-1)!);
          lines.push(`tolerance ${closed ? "0.1" : "0.01"}`);
          transform(z);
          pigment(pen);
          lines.push("}");
        }
        if (op === "P" && fill !== "transparent") {
          lines.push(`polygon { ${vertices.length},`);
          for (const vertex of vertices) lines.push(vector(vertex[0]!, vertex[1]!, 0));
          transform(z);
          pigment(fill, 0.25);
          lines.push("}");
        }
      }
    }
    for (const child of element.children) visit(child, active, depth);
  };
  visit(root);
  lines.push("//*** end_page", "//*** end_graph");
  return lines.finish();
}
