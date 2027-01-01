import { flowchartContours } from "./flowchart-shapes.js";
import type {
  MermaidBudget,
  MermaidScene,
  MmdcSettings,
  SceneLabelPill,
  SceneMarker,
  SceneNode,
  SceneTextLine
} from "./contracts.js";
import { parseCssColor } from "./theme.js";

const encoder = new TextEncoder();
const identityDrawingStyle = Object.freeze({ styleSvg: (svg: string) => svg });

export function escapeXml(raw: string): string {
  let out = "";
  for (let i = 0; i < raw.length; i++) {
    const ch = raw[i]!;
    if (ch === "&") out += "&amp;";
    else if (ch === "<") out += "&lt;";
    else if (ch === ">") out += "&gt;";
    else if (ch === '"') out += "&quot;";
    else if (ch === "'") out += "&#39;";
    else out += ch;
  }
  return out;
}

function renderTextLine(line: SceneTextLine, themeFontFamily: string, monoFontFamily: string): string {
  if (!line.text) return "";
  const anchor =
    line.align === "center" ? "middle" : line.align === "right" ? "end" : "start";
  const family = line.fontFamily === "mono" ? monoFontFamily : themeFontFamily;
  const fontStyle = line.fontStyle ? ` font-style="${escapeXml(line.fontStyle)}"` : "";
  const text = `<text${fontStyle} xml:space="preserve" x="${line.x}" y="${line.y}" textLength="${line.width}" lengthAdjust="spacingAndGlyphs" fill="${escapeXml(line.color)}" font-family="${escapeXml(family)}" font-size="${line.fontSize}" font-weight="${line.cssFontWeight ?? (line.fontWeight >= 600 ? 700 : 400)}" text-anchor="${anchor}">${escapeXml(line.text)}</text>`;
  return line.href === undefined ? text : `<a href="${escapeXml(line.href)}">${text}</a>`;
}

function buildRoundedDiamondPath(x: number, y: number, w: number, h: number, r = 4): string {
  const cx = x + w / 2;
  const cy = y + h / 2;
  const top = { x: cx, y };
  const right = { x: x + w, y: cy };
  const bottom = { x: cx, y: y + h };
  const left = { x, y: cy };

  const dx = w / 2;
  const dy = h / 2;
  const len = Math.hypot(dx, dy);
  const ux = dx / len;
  const uy = dy / len;
  const cr = Math.min(r, len * 0.25);

  const p = (pt: { x: number; y: number }, ox: number, oy: number) =>
    `${Math.round((pt.x + ox) * 100) / 100} ${Math.round((pt.y + oy) * 100) / 100}`;

  return [
    `M ${p(top, ux * cr, uy * cr)}`,
    `L ${p(right, -ux * cr, -uy * cr)}`,
    `Q ${right.x} ${right.y} ${p(right, -ux * cr, uy * cr)}`,
    `L ${p(bottom, ux * cr, -uy * cr)}`,
    `Q ${bottom.x} ${bottom.y} ${p(bottom, -ux * cr, -uy * cr)}`,
    `L ${p(left, ux * cr, uy * cr)}`,
    `Q ${left.x} ${left.y} ${p(left, ux * cr, -uy * cr)}`,
    `L ${p(top, -ux * cr, uy * cr)}`,
    `Q ${top.x} ${top.y} ${p(top, ux * cr, uy * cr)}`,
    "Z"
  ].join(" ");
}

function renderMarker(marker: SceneMarker | undefined): string {
  if (!marker || marker.kind === "none") return "";
  const deg = Math.round(((marker.angleRadians * 180) / Math.PI) * 100) / 100;
  const tx = marker.tip.x;
  const ty = marker.tip.y;
  const transform = `translate(${tx}, ${ty}) rotate(${deg})`;

  switch (marker.kind) {
    case "arrow":
      // Sleek swept-back concave dart (length=9, width=7, inner notch=2.2):
      // Local coordinates placed so tip (9, 3.5) is at origin (0, 0): translate(-9, -3.5)
      return `<g transform="${transform}"><path d="M 0 0 L 9 3.5 L 0 7 L 2.2 3.5 Z" transform="translate(-9, -3.5)" fill="${escapeXml(marker.fill)}" stroke="${escapeXml(marker.stroke)}" stroke-width="1" stroke-linejoin="round"/></g>`;
    case "openArrow":
      return `<g transform="${transform}"><path d="M -8 -3.5 L 0 0 L -8 3.5" fill="none" stroke="${escapeXml(marker.stroke)}" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"/></g>`;
    case "cross":
      return `<g transform="${transform}"><path d="M -9 -4 L -1 4 M -9 4 L -1 -4" fill="none" stroke="${escapeXml(marker.stroke)}" stroke-width="1.75" stroke-linecap="round"/></g>`;
    case "umlHollowTriangle":
      return `<g transform="${transform}"><polygon points="-10,-4 0,0 -10,4" fill="${escapeXml(marker.fill)}" stroke="${escapeXml(marker.stroke)}" stroke-width="1.5" stroke-linejoin="round"/></g>`;
    case "umlComposition":
      return `<g transform="${transform}"><polygon points="-12,0 -6,-3.5 0,0 -6,3.5" fill="${escapeXml(marker.stroke)}" stroke="${escapeXml(marker.stroke)}" stroke-width="1.4" stroke-linejoin="round"/></g>`;
    case "umlAggregation":
      return `<g transform="${transform}"><polygon points="-12,0 -6,-3.5 0,0 -6,3.5" fill="${escapeXml(marker.fill)}" stroke="${escapeXml(marker.stroke)}" stroke-width="1.4" stroke-linejoin="round"/></g>`;
    case "erExactlyOne":
      return `<g transform="${transform}"><path d="M -5 -4.5 L -5 4.5 M -9 -4.5 L -9 4.5" fill="none" stroke="${escapeXml(marker.stroke)}" stroke-width="1.5" stroke-linecap="round"/></g>`;
    case "erZeroOrOne":
      return `<g transform="${transform}"><path d="M -4 -4.5 L -4 4.5" fill="none" stroke="${escapeXml(marker.stroke)}" stroke-width="1.5" stroke-linecap="round"/><circle cx="-10" cy="0" r="3.2" fill="${escapeXml(marker.fill)}" stroke="${escapeXml(marker.stroke)}" stroke-width="1.5"/></g>`;
    case "erOneOrMore":
      return `<g transform="${transform}"><path d="M -9 -4.5 L -9 4.5 M -9 0 L 0 -4.5 M -9 0 L 0 4.5" fill="none" stroke="${escapeXml(marker.stroke)}" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"/></g>`;
    case "erZeroOrMore":
      return `<g transform="${transform}"><path d="M -8 0 L 0 -4.5 M -8 0 L 0 4.5" fill="none" stroke="${escapeXml(marker.stroke)}" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"/><circle cx="-12" cy="0" r="3.2" fill="${escapeXml(marker.fill)}" stroke="${escapeXml(marker.stroke)}" stroke-width="1.5"/></g>`;
  }
}

function renderPill(
  pill: SceneLabelPill,
  fontFamily: string,
  monoFontFamily: string
): string {
  const linesSvg = pill.lines
    .map((l) => renderTextLine(l, fontFamily, monoFontFamily))
    .join("");
  return `<g class="mmdc-label-pill"><rect x="${pill.x}" y="${pill.y}" width="${pill.width}" height="${pill.height}" rx="${pill.rx}" fill="${escapeXml(pill.fill)}" stroke="${escapeXml(pill.stroke)}" stroke-width="1"/>${linesSvg}</g>`;
}

function renderNode(
  node: SceneNode,
  fontFamily: string,
  monoFontFamily: string,
  index: number,
  idPrefix: string
): string {
  const fillOpacity = node.fillOpacity === undefined ? "" : ` fill-opacity="${node.fillOpacity}"`;
  const filterAttr = node.shadow ? ` filter="url(#${idPrefix}mmdc-shadow)"` : "";
  if (node.shape === "stateStart") {
    const cx = node.x + node.width / 2;
    const cy = node.y + node.height / 2;
    const r = Math.min(node.width, node.height) / 2 - 2;
    return `<circle cx="${cx}" cy="${cy}" r="${r}" fill="${escapeXml(node.fill)}"${fillOpacity} stroke="${escapeXml(node.stroke)}" stroke-width="1.5"/>`;
  }
  if (node.shape === "stateEnd") {
    const cx = node.x + node.width / 2;
    const cy = node.y + node.height / 2;
    const rOuter = Math.min(node.width, node.height) / 2 - 1;
    const rInner = Math.max(4, rOuter - 5);
    return `<g><circle cx="${cx}" cy="${cy}" r="${rOuter}" fill="${escapeXml(node.fill)}"${fillOpacity} stroke="${escapeXml(node.stroke)}" stroke-width="1.5"/><circle cx="${cx}" cy="${cy}" r="${rInner}" fill="${escapeXml(node.stroke)}"${fillOpacity}/></g>`;
  }

  const strokeOpacity = node.strokeOpacity === undefined ? "" : ` stroke-opacity="${node.strokeOpacity}"`;
  const dashAttr = node.strokeDasharray === undefined ? "" : ` stroke-dasharray="${escapeXml(node.strokeDasharray)}"`;
  let shapeSvg: string;
  const contours = flowchartContours(node);
  if (contours) {
    shapeSvg = contours.map(contour => {
      const d = contour.points.map((point, index) => `${index ? "L" : "M"} ${point.x} ${point.y}`).join(" ") + (contour.closed ? " Z" : "");
      return `<path d="${d}" fill="${contour.filled ? escapeXml(node.fill) : "none"}"${fillOpacity} stroke="${escapeXml(node.stroke)}" stroke-width="${node.strokeWidth}"${strokeOpacity}${dashAttr} stroke-linejoin="round"/>`;
    }).join("");
  } else if (node.shape === "diamond") {
    const d = buildRoundedDiamondPath(node.x, node.y, node.width, node.height, 4);
    shapeSvg = `<path d="${d}" fill="${escapeXml(node.fill)}"${fillOpacity} stroke="${escapeXml(node.stroke)}" stroke-width="${node.strokeWidth}"${strokeOpacity}${dashAttr}${filterAttr}/>`;
  } else if (node.shape === "circle") {
    const cx = node.x + node.width / 2;
    const cy = node.y + node.height / 2;
    const r = Math.min(node.width, node.height) / 2;
    shapeSvg = `<circle cx="${cx}" cy="${cy}" r="${r}" fill="${escapeXml(node.fill)}"${fillOpacity} stroke="${escapeXml(node.stroke)}" stroke-width="${node.strokeWidth}"${strokeOpacity}${dashAttr}${filterAttr}/>`;
  } else if (node.headerFill && node.headerHeight) {
    const clipId = `${idPrefix}mmdc-node-clip-${index}`;
    shapeSvg =
      `<defs><clipPath id="${clipId}"><rect x="${node.x}" y="${node.y}" width="${node.width}" height="${node.height}" rx="${node.rx}"/></clipPath></defs>` +
      `<rect x="${node.x}" y="${node.y}" width="${node.width}" height="${node.height}" rx="${node.rx}" fill="${escapeXml(node.fill)}"${fillOpacity}${filterAttr}/>` +
      `<rect x="${node.x}" y="${node.y}" width="${node.width}" height="${node.headerHeight}" fill="${escapeXml(node.headerFill)}"${fillOpacity} clip-path="url(#${clipId})"/>` +
      `<rect x="${node.x}" y="${node.y}" width="${node.width}" height="${node.height}" rx="${node.rx}" fill="none" stroke="${escapeXml(node.stroke)}" stroke-width="${node.strokeWidth}"${strokeOpacity}${dashAttr}/>`;
  } else if (node.shape === "cylinder") {
    const x = node.x;
    const y = node.y;
    const w = node.width;
    const h = node.height;
    const rx = w / 2;
    const ry = Math.min(11, Math.max(9, Math.round(w * 0.075)));
    const lidColor = node.fill.toLowerCase() === "#172554" ? "#1e3a8a" : "#dbeafe";
    const outerD = `M ${x} ${y + ry} A ${rx} ${ry} 0 0 1 ${x + w} ${y + ry} L ${x + w} ${y + h - ry} A ${rx} ${ry} 0 0 1 ${x} ${y + h - ry} Z`;
    shapeSvg =
      `<path d="${outerD}" fill="${escapeXml(node.fill)}"${fillOpacity} stroke="${escapeXml(node.stroke)}" stroke-width="${node.strokeWidth}"${strokeOpacity}${dashAttr} stroke-linejoin="round"${filterAttr}/>` +
      `<ellipse cx="${x + rx}" cy="${y + ry}" rx="${rx}" ry="${ry}" fill="${lidColor}"${fillOpacity} stroke="${escapeXml(node.stroke)}" stroke-width="${node.strokeWidth}"${strokeOpacity}${dashAttr}/>`;
  } else if (node.shape === "hexagon") {
    const inset = 12;
    const x = node.x;
    const y = node.y;
    const w = node.width;
    const h = node.height;
    const cy = y + h / 2;
    shapeSvg = `<polygon points="${x + inset},${y} ${x + w - inset},${y} ${x + w},${cy} ${x + w - inset},${y + h} ${x + inset},${y + h} ${x},${cy}" fill="${escapeXml(node.fill)}"${fillOpacity} stroke="${escapeXml(node.stroke)}" stroke-width="${node.strokeWidth}"${strokeOpacity}${dashAttr} stroke-linejoin="round"${filterAttr}/>`;
  } else {
    shapeSvg = `<rect x="${node.x}" y="${node.y}" width="${node.width}" height="${node.height}" rx="${node.rx}" fill="${escapeXml(node.fill)}"${fillOpacity} stroke="${escapeXml(node.stroke)}" stroke-width="${node.strokeWidth}"${strokeOpacity}${dashAttr}${filterAttr}/>`;
  }

  const dividersSvg = node.dividers
    .map(
      (d) =>
        `<line x1="${d.x1}" y1="${d.y1}" x2="${d.x2}" y2="${d.y2}" stroke="${escapeXml(d.stroke)}" stroke-width="1"/>`
    )
    .join("");

  const badgesSvg = node.badges
    .map(
      (b) =>
        `<rect x="${b.x}" y="${b.y}" width="${b.width}" height="${b.height}" rx="${b.rx}" fill="${escapeXml(b.fill)}" stroke="${escapeXml(b.stroke)}" stroke-width="1"/>` +
        renderTextLine(b.text, fontFamily, monoFontFamily)
    )
    .join("");

  const linesSvg = node.lines
    .map((l) => renderTextLine(l, fontFamily, monoFontFamily))
    .join("");

  const content = `<g class="${escapeXml(["mmdc-node", ...(node.classes ?? [])].join(" "))}" data-id="${escapeXml(node.id)}"${node.icon ? ` data-icon="${escapeXml(node.icon)}"` : ""}${node.opacity === undefined ? "" : ` opacity="${node.opacity}"`}>${shapeSvg}${dividersSvg}${badgesSvg}${linesSvg}</g>`;
  return node.href === undefined ? content : `<a href="${escapeXml(node.href)}">${content}</a>`;
}

export function* serializeSceneToSvgSteps(
  scene: MermaidScene,
  budget?: MermaidBudget,
  svgId?: string,
  drawingStyle: MmdcSettings["drawingStyle"] = identityDrawingStyle
): Generator<void, string> {
  // Admit the retained fragments and joined SVG before serialization. XML escaping
  // expands source text; each scene record also emits markup and numeric geometry.
  budget?.chargeMemoryBytes(8192 + 8192 * (
    scene.nodes.length + scene.edges.length + scene.groups.length + scene.notes.length +
    scene.lifelines.length + scene.activations.length + (scene.slices?.length ?? 0)
  ));
  for (const item of [...scene.nodes, ...scene.edges]) {
    budget?.chargeMemoryBytes((item.strokeDasharray?.length ?? 0) * 12);
  }
  const { theme } = scene;
  const idPrefix = svgId === undefined ? "" : `svg-${Array.from(svgId, ch => ch.codePointAt(0)!.toString(16)).join("-")}-`;
  const parts: string[] = [];
  let work = 0;

  parts.push(
    `<svg xmlns="http://www.w3.org/2000/svg"${svgId === undefined ? "" : ` id="${escapeXml(svgId)}"`} width="${scene.width}" height="${scene.height}" viewBox="${scene.viewBox.x} ${scene.viewBox.y} ${scene.viewBox.width} ${scene.viewBox.height}" role="img">`
  );

  if (scene.title) {
    parts.push(`<title>${escapeXml(scene.title)}</title>`);
  }
  if (scene.description) {
    parts.push(`<desc>${escapeXml(scene.description)}</desc>`);
  }

  const shadow = parseCssColor(theme.shadowColor);
  parts.push(
    `<defs>` +
      `<filter id="${idPrefix}mmdc-shadow" x="-12%" y="-12%" width="124%" height="132%">` +
      // Match the three translucent shadow layers in the Rust vector scene.
      [0.08, 0.12, 0.18].map((alpha, i) =>
        `<feOffset in="SourceAlpha" dy="${3 - i}" result="offset${i}"/>` +
        `<feFlood flood-color="rgb(${shadow.r},${shadow.g},${shadow.b})" flood-opacity="${Math.round(shadow.a * alpha) / 255}"/>` +
        `<feComposite in2="offset${i}" operator="in" result="shade${i}"/>`
      ).join("") +
      `<feMerge><feMergeNode in="shade0"/><feMergeNode in="shade1"/><feMergeNode in="shade2"/><feMergeNode in="SourceGraphic"/></feMerge>` +
      `</filter>` +
      `<marker id="${idPrefix}mmdc-dart" viewBox="0 0 9 7" refX="9" refY="3.5" markerWidth="9" markerHeight="7" orient="auto-start-reverse">` +
      `<path d="M 0 0 L 9 3.5 L 0 7 L 2.2 3.5 Z" fill="${escapeXml(theme.edge)}" stroke-linejoin="round"/>` +
      `</marker>` +
      `</defs>`
  );

  if (scene.backgroundColor.toLowerCase() !== "transparent") {
    // Cover the viewport, including the margins from SVG's default xMidYMid meet.
    const scale = Math.min(scene.width / scene.viewBox.width, scene.height / scene.viewBox.height);
    const width = scene.width / scale, height = scene.height / scale;
    const x = scene.viewBox.x + (scene.viewBox.width - width) / 2;
    const y = scene.viewBox.y + (scene.viewBox.height - height) / 2;
    parts.push(
      `<rect x="${x}" y="${y}" width="${width}" height="${height}" fill="${escapeXml(scene.backgroundColor)}"/>`
    );
  }

  // Sequence backgrounds sit behind lifelines; headers are painted above activations.
  for (const participantBoxes of [true, false]) {
    if (!participantBoxes) {
      // Lifelines
      for (const life of scene.lifelines) {
        if (++work % 16 === 0) yield;
        parts.push(
          `<line x1="${life.x}" y1="${life.y1}" x2="${life.x}" y2="${life.y2}" stroke="${escapeXml(life.stroke)}" stroke-width="1.25" stroke-dasharray="5 5"/>`
        );
      }
    }
    // Groups
    scene.groups.forEach((group, idx) => {
      if ((group.kind === "participantBox" || group.kind === "sequenceBlock") !== participantBoxes) return;
      const clipId = `${idPrefix}mmdc-group-clip-${idx}`;
      const dashAttr = group.dashed ? ` stroke-dasharray="6 4"` : "";
      parts.push(
        `<g class="mmdc-group" data-id="${escapeXml(group.id)}">` +
          `<defs><clipPath id="${clipId}"><rect x="${group.x}" y="${group.y}" width="${group.width}" height="${group.height}" rx="${group.rx}"/></clipPath></defs>` +
          `<rect x="${group.x}" y="${group.y}" width="${group.width}" height="${group.height}" rx="${group.rx}" fill="${escapeXml(group.fill)}"/>` +
          `<rect x="${group.x}" y="${group.y}" width="${group.width}" height="${group.headerHeight}" fill="${escapeXml(group.headerFill)}" clip-path="url(#${clipId})"/>` +
          `<line x1="${group.x}" y1="${group.y + group.headerHeight}" x2="${group.x + group.width}" y2="${group.y + group.headerHeight}" stroke="${escapeXml(group.stroke)}" stroke-width="1"/>` +
          `<rect x="${group.x}" y="${group.y}" width="${group.width}" height="${group.height}" rx="${group.rx}" fill="none" stroke="${escapeXml(group.stroke)}" stroke-width="${group.strokeWidth}"${dashAttr}/>` +
          (group.kind === "sequenceBlock" ? "" : renderTextLine(group.label, theme.fontFamily, theme.monospaceFontFamily))
      );
      if (group.sectionDividers) {
        for (const div of group.sectionDividers) {
          parts.push(
            `<line x1="${group.x}" y1="${div.y}" x2="${group.x + group.width}" y2="${div.y}" stroke="${escapeXml(group.stroke)}" stroke-width="1" stroke-dasharray="5 4"/>`
          );
          if (div.label) {
            const padX = 6;
            const pillW = Math.ceil(div.label.width + padX * 2);
            parts.push(`<rect x="${div.label.x - padX}" y="${div.y + 3}" width="${pillW}" height="17" rx="4" fill="${escapeXml(theme.surface)}" stroke="${escapeXml(theme.border)}" stroke-width="0.75"/>`);
            parts.push(renderTextLine(div.label, theme.fontFamily, theme.monospaceFontFamily));
          }
        }
      }
      parts.push(`</g>`);
    });
  }

  // Activations
  for (const act of scene.activations) {
    if (++work % 16 === 0) yield;
    parts.push(
      `<rect x="${act.x}" y="${act.y}" width="${act.width}" height="${act.height}" rx="2" fill="${escapeXml(act.fill)}" stroke="${escapeXml(act.stroke)}" stroke-width="1.25"/>`
    );
  }

  // Keep sequence headers above activations, matching the raster and native layers.
  for (const group of scene.groups) {
    if (group.kind !== "sequenceBlock" || group.headerHeight === 0) continue;
    parts.push(
      `<rect x="${group.x + 1}" y="${group.y + 1}" width="${group.width - 2}" height="${group.headerHeight}" rx="${Math.max(0, group.rx - 1)}" fill="${escapeXml(group.headerFill)}" stroke="${escapeXml(group.stroke)}" stroke-width="1"/>` +
      renderTextLine(group.label, theme.fontFamily, theme.monospaceFontFamily)
    );
  }

  // Edges (strokes + arrowheads)
  for (const edge of scene.edges) {
    if (++work % 16 === 0) yield;
    const fillOpacity = edge.fillOpacity === undefined ? "" : ` fill-opacity="${edge.fillOpacity}"`;
    const strokeOpacity = edge.strokeOpacity === undefined ? "" : ` stroke-opacity="${edge.strokeOpacity}"`;
    const dasharray = edge.strokeDasharray ?? (edge.lineStyle === "dotted" ? "5 4" : undefined);
    const dash = dasharray === undefined ? "" : ` stroke-dasharray="${escapeXml(dasharray)}"`;
    parts.push(
      `<g class="mmdc-edge" data-id="${escapeXml(edge.id)}"${edge.opacity === undefined ? "" : ` opacity="${edge.opacity}"`}>` +
        `<path d="${edge.d}" fill="none"${fillOpacity} stroke="${escapeXml(edge.stroke)}" stroke-width="${edge.strokeWidth}" stroke-linecap="round" stroke-linejoin="round"${strokeOpacity}${dash}/>` +
        renderMarker(edge.startMarker) +
        renderMarker(edge.endMarker) +
        `</g>`
    );
  }

  // Nodes
  for (const slice of scene.slices ?? []) parts.push(`<polygon class="mmdc-pie-slice" points="${slice.points.map(point => `${point.x},${point.y}`).join(" ")}" fill="${escapeXml(slice.fill)}" />`);
  for (let idx = 0; idx < scene.nodes.length; idx++) {
    if (++work % 16 === 0) yield;
    const node = scene.nodes[idx]!;
    parts.push(renderNode(node, theme.fontFamily, theme.monospaceFontFamily, idx, idPrefix));
  }

  // Edge label pills on top of edges & nodes
  for (const edge of scene.edges) {
    if (++work % 16 === 0) yield;
    if (edge.labelPill) {
      parts.push(renderPill(edge.labelPill, theme.fontFamily, theme.monospaceFontFamily));
    }
    if (edge.sourceLabelPill) {
      parts.push(renderPill(edge.sourceLabelPill, theme.fontFamily, theme.monospaceFontFamily));
    }
    if (edge.targetLabelPill) {
      parts.push(renderPill(edge.targetLabelPill, theme.fontFamily, theme.monospaceFontFamily));
    }
  }

  // Notes
  for (const note of scene.notes) {
    if (++work % 16 === 0) yield;
    const filterAttr = note.shadow ? ` filter="url(#${idPrefix}mmdc-shadow)"` : "";
    const linesSvg = note.lines
      .map((l) => renderTextLine(l, theme.fontFamily, theme.monospaceFontFamily))
      .join("");
    parts.push(
      `<g class="mmdc-note" data-id="${escapeXml(note.id)}">` +
        `<rect x="${note.x}" y="${note.y}" width="${note.width}" height="${note.height}" rx="${note.rx}" fill="${escapeXml(note.fill)}" stroke="${escapeXml(note.stroke)}" stroke-width="1.25"${filterAttr}/>` +
        linesSvg +
        `</g>`
    );
  }

  parts.push(`</svg>`);
  const serialized = parts.join("\n");
  budget?.check();
  const svg = drawingStyle.styleSvg(serialized);
  // Retain the styled string and its UTF-8 encoding in addition to serialization.
  if (svg !== serialized) budget?.chargeMemoryBytes(svg.length * 5);
  budget?.chargeOutputBytes(encoder.encode(svg).byteLength);
  return svg;
}

export function serializeSceneToSvg(scene: MermaidScene, budget?: MermaidBudget, svgId?: string): string {
  const steps = serializeSceneToSvgSteps(scene, budget, svgId);
  let step = steps.next();
  while (!step.done) step = steps.next();
  return step.value;
}
