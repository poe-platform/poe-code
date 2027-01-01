import { compactRanksSteps } from "./ranks.js";
import { drainWork } from "../work.js";
import { routeGraphEdgesSteps } from "./routing.js";
import {
  admitMermaidLimits,
  MermaidBudget,
  type DocumentEdge,
  type DocumentGroup,
  type DocumentNode,
  type MermaidDocument,
  type MermaidLayoutOptions,
  type MermaidScene,
  type MermaidThemeTokens,
  type PathSegment,
  type Point,
  type SceneBadge,
  type SceneDivider,
  type SceneEdge,
  type SceneGroup,
  type SceneLabelPill,
  type SceneNote,
  type SceneNode,
  type SceneTextLine
} from "../contracts.js";
import { rectsIntersect, snapTo8 } from "../geometry.js";
import { measureLineWidth, measureTextBlock } from "../text.js";
import { readableTextColor, resolveMermaidTheme, uiFont } from "../theme.js";


interface SizedNode {
  readonly doc: DocumentNode;
  readonly width: number;
  readonly height: number;
  readonly rx: number;
  readonly headerHeight?: number | undefined;
}

function measureNodeBox(node: DocumentNode, theme: MermaidThemeTokens): SizedNode {
  const fontSize = node.style?.fontSize ?? theme.fontSize;
  const lineHeight = node.style?.fontSize === undefined ? theme.lineHeight : fontSize * theme.lineHeight / theme.fontSize;
  if (node.shape === "stateStart" || node.shape === "stateEnd") {
    return { doc: node, width: 28, height: 28, rx: 14 };
  }

  if (node.shape === "classCard" || node.shape === "erEntity") {
    const titleMeasure = measureTextBlock(node.label, {
      maxWidth: theme.wrappingWidth,
      fontSize,
      lineHeight,
      fontFamily: uiFont(theme),
      fontWeight: 600
    });
    const stereoWidth = node.stereotype
      ? measureLineWidth(`«${node.stereotype}»`, theme.secondaryFontSize, uiFont(theme), 500)
      : 0;
    const headerHeight = node.stereotype
      ? Math.max(46, titleMeasure.height + 30)
      : Math.max(36, titleMeasure.height + 16);

    let maxRowWidth = Math.max(titleMeasure.width, stereoWidth) + 36;
    const attrs = node.attributes ?? [];
    const methods = node.methods ?? [];

    for (const member of [...attrs, ...methods]) {
      const leftText = `${member.visibility ?? ""}${member.name}${member.isMethod ? "()" : ""}`;
      const leftW = measureLineWidth(leftText, theme.secondaryFontSize, uiFont(theme), 500);
      const rightW = member.typeOrReturn
        ? measureLineWidth(member.typeOrReturn, theme.secondaryFontSize, "mono", 400) + 16
        : 0;
      const badgeW = member.badge ? 34 : 0;
      const rowW = leftW + rightW + badgeW + 40;
      if (rowW > maxRowWidth) maxRowWidth = rowW;
    }

    const attrHeight = attrs.length > 0 ? attrs.length * 22 + 12 : 0;
    const methodHeight =
      node.shape === "classCard" && methods.length > 0 ? methods.length * 22 + 12 : 0;
    const totalHeight = Math.max(
      48,
      snapTo8(headerHeight + (attrHeight || (node.shape === "erEntity" ? 12 : 0)) + methodHeight)
    );
    const totalWidth = Math.max(128, snapTo8(maxRowWidth));

    return {
      doc: node,
      width: totalWidth,
      height: totalHeight,
      rx: 8,
      headerHeight
    };
  }

  const measured = measureTextBlock(node.label, {
    maxWidth: theme.wrappingWidth,
    fontSize,
    lineHeight,
    fontFamily: uiFont(theme),
    fontWeight: node.style?.fontWeight === undefined ? 500 : node.style.fontWeight >= 600 ? 700 : 400
  });

  if (node.shape === "diamond") {
    const width = Math.max(120, snapTo8((measured.width + 36) * 1.68));
    const height = Math.max(72, snapTo8((measured.height + 22) * 1.68));
    return { doc: node, width, height, rx: 4 };
  }

  if (node.shape === "cross-circ" && node.label) {
    // Fit the label above both diagonals, with its top corners inside the circle.
    const halfWidth = measured.width / 2 + 8;
    const diameter = Math.max(64, snapTo8(2 * (Math.hypot(halfWidth, halfWidth + measured.height) + 4)));
    return { doc: node, width: diameter, height: diameter, rx: diameter / 2 };
  }
  if (["circle", "dbl-circ", "cross-circ"].includes(node.shape)) {
    const diameter = Math.max(64, snapTo8(Math.hypot(measured.width + 28, measured.height + 24)));
    return { doc: node, width: diameter, height: diameter, rx: Math.round(diameter / 2) };
  }

  if (node.shape === "fork") return { doc: node, width: 88, height: 12, rx: 0 };
  if (node.shape === "f-circ") return { doc: node, width: 20, height: 20, rx: 10 };
  if (node.shape === "hourglass" && node.label) {
    return { doc: node, width: Math.max(120, snapTo8(measured.width * 2 + 48)), height: Math.max(80, snapTo8((measured.height + 12) * 4)), rx: 0 };
  }
  if (node.shape === "bolt" && node.label) {
    // The centered label fits inside the bolt's middle 60% width and 20% height.
    return { doc: node, width: Math.max(120, snapTo8((measured.width + 24) / 0.6)), height: Math.max(80, snapTo8((measured.height + 12) / 0.2)), rx: 0 };
  }
  if (["lean-l", "lean-r", "trap-b", "trap-t", "bow-rect", "odd"].includes(node.shape)) {
    // Reserve 18% on each side for slanted and inward-curving contours.
    return { doc: node, width: Math.max(88, snapTo8((measured.width + 24) / 0.64)), height: Math.max(40, snapTo8(measured.height + 22)), rx: 0 };
  }
  if (["tri", "flip-tri", "hourglass", "bolt"].includes(node.shape)) {
    return { doc: node, width: Math.max(120, snapTo8(measured.width * 2 + 48)), height: Math.max(80, snapTo8(measured.height * 2 + 48)), rx: 0 };
  }
  if (node.shape === "lin-cyl") {
    return { doc: node, width: Math.max(88, snapTo8(measured.width + 36)), height: Math.max(64, snapTo8((measured.height + 14) / 0.56)), rx: 0 };
  }
  const extraW =
    node.shape === "subroutine" || node.shape === "hexagon"
      ? 48
      : node.shape === "cylinder"
        ? 30
        : 36;
  const extraH = node.shape === "cylinder" ? 38 : 22;
  const width = Math.max(node.shape === "cylinder" ? 104 : 88, snapTo8(measured.width + extraW));
  const height = Math.max(node.shape === "cylinder" ? 60 : 40, snapTo8(measured.height + extraH));
  const rx =
    node.shape === "stadium"
      ? Math.round(height / 2)
      : node.shape === "rounded"
        ? 12
        : theme.cornerRadius;

  return { doc: node, width, height, rx };
}

function buildSceneNode(
  sized: SizedNode,
  x: number,
  y: number,
  theme: MermaidThemeTokens
): SceneNode {
  const { doc, width, height, rx, headerHeight } = sized;
  const fontSize = doc.style?.fontSize ?? theme.fontSize;
  const lineHeight = doc.style?.fontSize === undefined ? theme.lineHeight : fontSize * theme.lineHeight / theme.fontSize;
  const isAccent =
    doc.accent === true ||
    doc.shape === "diamond" ||
    doc.shape === "stadium" ||
    doc.shape === "circle" ||
    doc.shape === "cylinder" ||
    doc.shape === "hexagon";

  const fill =
    ["stateStart", "fork", "f-circ"].includes(doc.shape)
      ? theme.accent
      : doc.shape === "stateEnd"
        ? theme.surface
        : isAccent
          ? theme.surfaceAccent
          : theme.surface;
  const stroke =
    doc.shape === "stateStart" || doc.shape === "stateEnd" || isAccent
      ? theme.accentBorder
      : theme.border;

  if (doc.shape === "stateStart" || doc.shape === "stateEnd") {
    return {
      id: doc.id,
      shape: doc.shape,
      x,
      y,
      width,
      height,
      rx,
      fill,
      stroke,
      strokeWidth: 1.5,
      shadow: false,
      groupId: doc.groupId,
      lines: [],
      dividers: [],
      badges: []
    };
  }

  if (doc.shape === "classCard" || doc.shape === "erEntity") {
    const hHeight = headerHeight ?? 36;
    const lines: SceneTextLine[] = [];
    const dividers: SceneDivider[] = [];
    const badges: SceneBadge[] = [];

    if (doc.stereotype) {
      const stText = `«${doc.stereotype}»`;
      lines.push({
        text: stText,
        width: measureLineWidth(stText, theme.secondaryFontSize, uiFont(theme), 500),
        x: Math.round(x + width / 2),
        y: Math.round(y + 15),
        fontSize: theme.secondaryFontSize,
        fontWeight: 500,
        fontFamily: uiFont(theme),
        color: theme.mutedText,
        align: "center"
      });
    }

    const title = measureTextBlock(doc.label, {
      maxWidth: theme.wrappingWidth, fontSize, lineHeight,
      fontFamily: uiFont(theme), fontWeight: 600
    });
    const stereoHeight = doc.stereotype ? 22 : 0;
    const titleTop = y + stereoHeight + (hHeight - stereoHeight - title.height) / 2;
    for (const [index, line] of title.lines.entries()) {
      lines.push({
        text: line.text, width: line.width, x: Math.round(x + width / 2),
        y: Math.round(titleTop + fontSize + 1 + index * lineHeight),
        fontSize, fontWeight: 600, fontFamily: uiFont(theme), color: theme.text, align: "center"
      });
    }

    let cursorY = y + hHeight;
    const attrs = doc.attributes ?? [];
    const methods = doc.methods ?? [];

    if (attrs.length > 0 || methods.length > 0) {
      dividers.push({
        x1: x,
        y1: cursorY,
        x2: x + width,
        y2: cursorY,
        stroke: theme.border
      });
    }

    if (attrs.length > 0) {
      cursorY += 6;
      for (const attr of attrs) {
        const rowY = cursorY + 15;
        const leftLabel = `${attr.visibility ?? ""}${attr.name}`;
        lines.push({
          text: leftLabel,
          width: measureLineWidth(leftLabel, theme.secondaryFontSize, uiFont(theme), 500),
          x: x + 14,
          y: rowY,
          fontSize: theme.secondaryFontSize,
          fontWeight: 500,
          fontFamily: uiFont(theme),
          color: theme.text,
          align: "left"
        });

        let rightEdge = x + width - 14;
        if (attr.badge) {
          const bw = 26;
          const bh = 15;
          const bx = rightEdge - bw;
          const by = cursorY + 3;
          badges.push({
            x: bx,
            y: by,
            width: bw,
            height: bh,
            rx: 4,
            fill: theme.accentSurface,
            stroke: theme.accentBorder,
            text: {
              text: attr.badge,
              width: measureLineWidth(attr.badge, 9.5, "mono", 600),
              x: Math.round(bx + bw / 2),
              y: Math.round(by + 11),
              fontSize: 9.5,
              fontWeight: 600,
              fontFamily: "mono",
              color: theme.accent,
              align: "center"
            }
          });
          rightEdge = bx - 8;
        }

        if (attr.typeOrReturn) {
          lines.push({
            text: attr.typeOrReturn,
            width: measureLineWidth(attr.typeOrReturn, theme.secondaryFontSize, "mono", 400),
            x: rightEdge,
            y: rowY,
            fontSize: theme.secondaryFontSize,
            fontWeight: 400,
            fontFamily: "mono",
            color: theme.mutedText,
            align: "right"
          });
        }
        cursorY += 22;
      }
      cursorY += 6;
    }

    if (doc.shape === "classCard" && methods.length > 0) {
      dividers.push({
        x1: x,
        y1: cursorY,
        x2: x + width,
        y2: cursorY,
        stroke: theme.border
      });
      cursorY += 6;
      for (const method of methods) {
        const rowY = cursorY + 15;
        const leftLabel = `${method.visibility ?? ""}${method.name}${method.name.includes("(") ? "" : "()"}`;
        lines.push({
          text: leftLabel,
          width: measureLineWidth(leftLabel, theme.secondaryFontSize, uiFont(theme), 500),
          x: x + 14,
          y: rowY,
          fontSize: theme.secondaryFontSize,
          fontWeight: 500,
          fontFamily: uiFont(theme),
          color: theme.text,
          align: "left"
        });
        if (method.typeOrReturn) {
          lines.push({
            text: method.typeOrReturn,
            width: measureLineWidth(method.typeOrReturn, theme.secondaryFontSize, "mono", 400),
            x: x + width - 14,
            y: rowY,
            fontSize: theme.secondaryFontSize,
            fontWeight: 400,
            fontFamily: "mono",
            color: theme.mutedText,
            align: "right"
          });
        }
        cursorY += 22;
      }
    }

    return {
      id: doc.id,
      shape: doc.shape,
      x,
      y,
      width,
      height,
      rx,
      fill: theme.surface,
      headerFill: theme.groupHeaderSurface,
      headerHeight: hHeight,
      stroke: theme.border,
      strokeWidth: theme.strokeWidth,
      shadow: true,
      groupId: doc.groupId,
      lines,
      dividers,
      badges
    };
  }

  const fontWeight = doc.style?.fontWeight === undefined ? 500 : doc.style.fontWeight >= 600 ? 700 : 400;
  const measured = measureTextBlock(doc.label, {
    maxWidth: theme.wrappingWidth,
    fontSize,
    lineHeight,
    fontFamily: uiFont(theme),
    fontWeight
  });
  const totalTextHeight = measured.lines.length * lineHeight;
  const labelOffset = doc.shape === "tri" ? height / 4 : doc.shape === "flip-tri" ? -height / 4
    : doc.shape === "lin-cyl" ? height * 0.22 : doc.shape === "cylinder" ? 8 : 0;
  const startY = doc.shape === "hourglass"
    ? y + 12 + fontSize + 1
    : doc.shape === "cross-circ"
      ? y + height / 2 - measured.width / 2 - 8 - totalTextHeight + fontSize + 1
      : y + (height - totalTextHeight) / 2 + fontSize + 1 + labelOffset;

  const lines: SceneTextLine[] = (["fork", "f-circ"].includes(doc.shape) ? [] : measured.lines).map((line, idx) => ({
    text: line.text,
    width: line.width,
    x: Math.round(x + width / 2),
    y: Math.round(startY + idx * lineHeight),
    fontSize,
    fontWeight,
    cssFontWeight: doc.style?.fontWeight,
    fontFamily: uiFont(theme),
    color: isAccent ? theme.accentText : theme.text,
    align: "center"
  }));

  return {
    id: doc.id,
    shape: doc.shape,
    x,
    y,
    width,
    height,
    rx,
    fill,
    stroke,
    strokeWidth: theme.strokeWidth,
    shadow: true,
    groupId: doc.groupId,
    lines,
    dividers:
      doc.shape === "subroutine"
        ? [
            { x1: x + 11, y1: y, x2: x + 11, y2: y + height, stroke: theme.accentBorder },
            { x1: x + width - 11, y1: y, x2: x + width - 11, y2: y + height, stroke: theme.accentBorder }
          ]
        : [],
    badges: []
  };
}

function getGroupAncestors(
  groupId: string | undefined,
  groupById: ReadonlyMap<string, DocumentGroup>
): readonly string[] {
  const chain: string[] = [];
  let current = groupId;
  while (current) {
    chain.push(current);
    current = groupById.get(current)?.parentId;
  }
  return chain;
}

function shiftEdge(edge: SceneEdge, dx: number, dy: number): SceneEdge {
  const shiftPt = (p: Point): Point => ({
    x: Math.round((p.x + dx) * 100) / 100,
    y: Math.round((p.y + dy) * 100) / 100
  });
  const shiftPill = (pill: SceneLabelPill | undefined): SceneLabelPill | undefined =>
    pill
      ? {
          ...pill,
          x: pill.x + dx,
          y: pill.y + dy,
          lines: pill.lines.map((l) => ({ ...l, x: l.x + dx, y: l.y + dy }))
        }
      : undefined;

  const segments: PathSegment[] = edge.segments.map((seg) =>
    seg.kind === "Q"
      ? {
          kind: "Q",
          cx: Math.round((seg.cx + dx) * 100) / 100,
          cy: Math.round((seg.cy + dy) * 100) / 100,
          x: Math.round((seg.x + dx) * 100) / 100,
          y: Math.round((seg.y + dy) * 100) / 100
        }
      : {
          kind: seg.kind,
          x: Math.round((seg.x + dx) * 100) / 100,
          y: Math.round((seg.y + dy) * 100) / 100
        }
  );
  const d = segments
    .map((s) => (s.kind === "Q" ? `Q ${s.cx} ${s.cy} ${s.x} ${s.y}` : `${s.kind} ${s.x} ${s.y}`))
    .join(" ");

  return {
    ...edge,
    points: edge.points.map(shiftPt),
    segments,
    d,
    startMarker: edge.startMarker
      ? { ...edge.startMarker, tip: shiftPt(edge.startMarker.tip) }
      : undefined,
    endMarker: edge.endMarker
      ? { ...edge.endMarker, tip: shiftPt(edge.endMarker.tip) }
      : undefined,
    labelPill: shiftPill(edge.labelPill),
    sourceLabelPill: shiftPill(edge.sourceLabelPill),
    targetLabelPill: shiftPill(edge.targetLabelPill),
    sourcePort: shiftPt(edge.sourcePort),
    targetPort: shiftPt(edge.targetPort)
  };
}

export function* layoutGraphDocumentSteps(
  document: MermaidDocument,
  options?: MermaidLayoutOptions
): Generator<void, MermaidScene, void> {
  yield;

  let work = 0;

  const limits = admitMermaidLimits(options?.limits, options?.settings?.limits
    ? admitMermaidLimits(options.settings.limits)
    : undefined);
  const budget = options?.budget ?? new MermaidBudget(limits, options?.signal);
  const { tokens, backgroundColor } = resolveMermaidTheme(options);
  const theme = document.family === "architecture" ? {...tokens, rankGap: Math.max(tokens.rankGap, 128)} : tokens;

  const originalDocument = document;
  const localScenes = new Map<string, { scene: MermaidScene; groupId: string }>();
  const originalGroups = new Map(document.groups.map(group => [group.id, group]));
  // An isolated directed subgraph is laid out once, then occupies a single box in its parent.
  // Mermaid ignores local direction when a member has an edge outside the subgraph.
  for (const group of originalDocument.groups) {
    if (!group.direction || !document.groups.some(candidate => candidate.id === group.id)) continue;
    yield;
    budget.chargeWork(document.nodes.length + document.edges.length + document.groups.length);
    const members = new Set(document.nodes.filter(node => getGroupAncestors(node.groupId, originalGroups).includes(group.id)).map(node => node.id));
    if (!members.size || document.edges.some(edge => members.has(edge.from) !== members.has(edge.to))) continue;
    const descendants = new Set(document.groups.filter(candidate => candidate.id !== group.id && getGroupAncestors(candidate.parentId, originalGroups).includes(group.id)).map(candidate => candidate.id));
    const local = yield* layoutGraphDocumentSteps({
      ...document, direction: group.direction, title: undefined, description: undefined,
      nodes: document.nodes.filter(node => members.has(node.id)).map(node => ({ ...node, groupId: node.groupId === group.id ? undefined : node.groupId })),
      groups: document.groups.filter(candidate => descendants.has(candidate.id)).map(candidate => ({ ...candidate, parentId: candidate.parentId === group.id ? undefined : candidate.parentId })),
      edges: document.edges.filter(edge => members.has(edge.from)), notes: []
    }, { ...options, budget });
    const id = members.values().next().value!;
    localScenes.set(id, { scene: local, groupId: group.id });
    document = {
      ...document,
      nodes: [...document.nodes.filter(node => !members.has(node.id)), { id, label: "", shape: "rect", groupId: group.id }],
      groups: document.groups.filter(candidate => !descendants.has(candidate.id)),
      edges: document.edges.filter(edge => !members.has(edge.from))
    };
  }

  const parallelDegree = new Map<string, number>();
  const incomingDegree = new Map<string, number>();
  const outgoingDegree = new Map<string, number>();
  const pairSeen = new Map<string, number>();
  for (const e of document.edges) {
    if (++work % 256 === 0) yield;

    if (e.from === e.to) continue;
    incomingDegree.set(e.to, (incomingDegree.get(e.to) ?? 0) + 1);
    outgoingDegree.set(e.from, (outgoingDegree.get(e.from) ?? 0) + 1);
    const pk = e.from < e.to ? e.from + "::" + e.to : e.to + "::" + e.from;
    const c = (pairSeen.get(pk) ?? 0) + 1;
    pairSeen.set(pk, c);
    if (c > 1) {
      parallelDegree.set(e.from, Math.max(parallelDegree.get(e.from) ?? 1, c));
      parallelDegree.set(e.to, Math.max(parallelDegree.get(e.to) ?? 1, c));
    }
  }
  const sizedNodes = document.nodes.map((n) => {
    const local = localScenes.get(n.id)?.scene;
    let base = local ? { doc: n, width: local.viewBox.width, height: local.viewBox.height, rx: 0 } : measureNodeBox(n, theme);
    const degree = Math.max(incomingDegree.get(n.id) ?? 0, outgoingDegree.get(n.id) ?? 0);
    if (degree > 4 && n.shape !== "stateStart" && n.shape !== "stateEnd") {
      const portBreadth = snapTo8((degree - 1) * 12 + 36);
      base = document.direction === "LR" || document.direction === "RL"
        ? { ...base, height: Math.max(base.height, portBreadth) }
        : { ...base, width: Math.max(base.width, portBreadth) };
    }
    const pDeg = parallelDegree.get(n.id) ?? 1;
    if (pDeg > 1) {
      return { ...base, height: Math.max(base.height, 64), width: Math.max(base.width, 128) };
    }
    return base;
  });
  const groupById = new Map(document.groups.map((g) => [g.id, g]));
  const groupOrder = new Map(document.groups.map((g, i) => [g.id, i]));

  // DFS cycle detection + longest-path ranking
  const adj = new Map<string, string[]>();
  for (const n of document.nodes) adj.set(n.id, []);
  const forwardEdges: { from: string; to: string; label?: string | undefined }[] = [];

  const visited = new Set<string>();
  const inStack = new Set<string>();
  const backEdgeSet = new Set<string>();

  for (const edge of document.edges) {
    if (++work % 256 === 0) yield;

    if (edge.from === edge.to) continue;
    adj.get(edge.from)?.push(edge.to);
  }

  const dfs = (u: string): void => {
    budget.chargeWork(1);
    visited.add(u);
    inStack.add(u);
    for (const v of adj.get(u) ?? []) {
      if (inStack.has(v)) {
        backEdgeSet.add(`${u}->${v}`);
      } else if (!visited.has(v)) {
        dfs(v);
      }
    }
    inStack.delete(u);
  };

  for (const n of document.nodes) {
    if (++work % 256 === 0) yield;

    if (!visited.has(n.id)) dfs(n.id);
  }

  for (const edge of document.edges) {
    if (++work % 256 === 0) yield;

    if (edge.from === edge.to) continue;
    if (backEdgeSet.has(`${edge.from}->${edge.to}`)) continue;
    forwardEdges.push({ from: edge.from, to: edge.to, label: edge.label });
  }

  const rawRank = new Map<string, number>();
  for (const n of document.nodes) rawRank.set(n.id, 0);

  const maxIterations = Math.max(1, document.nodes.length + 2);
  for (let iter = 0; iter < maxIterations; iter++) {
    if (++work % 256 === 0) yield;

    let changed = false;
    for (const fe of forwardEdges) {
      if (++work % 256 === 0) yield;

      budget.chargeWork(1);
      const rU = rawRank.get(fe.from) ?? 0;
      const rV = rawRank.get(fe.to) ?? 0;
      if (rV < rU + 1) {
        rawRank.set(fe.to, rU + 1);
        changed = true;
      }
    }
    if (!changed) break;
  }

  yield* compactRanksSteps(rawRank, forwardEdges, budget);

  // Ensure that if an external node u (outside group G) has a forward edge into any node inside group G,
  // all nodes inside group G have rank >= rank(u) + 1 so G never visually swallows its predecessor u.
  for (let pass = 0; pass < 3; pass++) {
    if (++work % 256 === 0) yield;

    let adjusted = false;
    for (const gid of groupById.keys()) {
      if (++work % 256 === 0) yield;

      let maxPredRank = -1;
      for (const fe of forwardEdges) {
        if (++work % 256 === 0) yield;

        const srcNode = document.nodes.find((n) => n.id === fe.from);
        const dstNode = document.nodes.find((n) => n.id === fe.to);
        if (!srcNode || !dstNode) continue;
        const srcInG = getGroupAncestors(srcNode.groupId, groupById).includes(gid);
        const dstInG = getGroupAncestors(dstNode.groupId, groupById).includes(gid);
        if (!srcInG && dstInG) {
          const rU = rawRank.get(fe.from) ?? 0;
          if (rU > maxPredRank) maxPredRank = rU;
        }
      }
      if (maxPredRank >= 0) {
        let minInternalRank = Infinity;
        for (const n of document.nodes) {
          if (++work % 256 === 0) yield;

          if (getGroupAncestors(n.groupId, groupById).includes(gid)) {
            const rN = rawRank.get(n.id) ?? 0;
            if (rN < minInternalRank) minInternalRank = rN;
          }
        }
        if (minInternalRank <= maxPredRank) {
          const delta = maxPredRank + 1 - minInternalRank;
          for (const n of document.nodes) {
            if (++work % 256 === 0) yield;

            if (getGroupAncestors(n.groupId, groupById).includes(gid)) {
              rawRank.set(n.id, (rawRank.get(n.id) ?? 0) + delta);
            }
          }
          adjusted = true;
        }
      }
    }
    if (adjusted) {
      for (let iter = 0; iter < maxIterations; iter++) {
        if (++work % 256 === 0) yield;

        let changed = false;
        for (const fe of forwardEdges) {
          if (++work % 256 === 0) yield;

          const rU = rawRank.get(fe.from) ?? 0;
          const rV = rawRank.get(fe.to) ?? 0;
          if (rV < rU + 1) {
            rawRank.set(fe.to, rU + 1);
            changed = true;
          }
        }
        if (!changed) break;
      }
    }
  }

  let maxRank = 0;
  for (const r of rawRank.values()) {
    if (++work % 256 === 0) yield;

    if (r > maxRank) maxRank = r;
  }

  const isReverse = document.direction === "BT" || document.direction === "RL";
  const isHorizontal = document.direction === "LR" || document.direction === "RL";
  const nodeRanks = new Map<string, number>();
  for (const [id, r] of rawRank) {
    if (++work % 256 === 0) yield;

    nodeRanks.set(id, isReverse ? maxRank - r : r);
  }

  // Group nodes by rank
  const rankLayers: SizedNode[][] = Array.from({ length: maxRank + 1 }, () => []);
  for (const sNode of sizedNodes) {
    if (++work % 256 === 0) yield;

    const r = nodeRanks.get(sNode.doc.id) ?? 0;
    rankLayers[r]!.push(sNode);
  }

  // Order nodes within each rank so subgraphs stay contiguous
  const sourceIndex = new Map(document.nodes.map((n, i) => [n.id, i]));
  for (const layer of rankLayers) {
    if (++work % 256 === 0) yield;

    layer.sort((a, b) => {
      const ancA = getGroupAncestors(a.doc.groupId, groupById);
      const ancB = getGroupAncestors(b.doc.groupId, groupById);
      const topA = ancA.length > 0 ? (groupOrder.get(ancA[ancA.length - 1]!) ?? 999) : 999;
      const topB = ancB.length > 0 ? (groupOrder.get(ancB[ancB.length - 1]!) ?? 999) : 999;
      if (topA !== topB) return topA - topB;
      const innerA = a.doc.groupId ? (groupOrder.get(a.doc.groupId) ?? 999) : 999;
      const innerB = b.doc.groupId ? (groupOrder.get(b.doc.groupId) ?? 999) : 999;
      if (innerA !== innerB) return innerA - innerB;
      return (sourceIndex.get(a.doc.id) ?? 0) - (sourceIndex.get(b.doc.id) ?? 0);
    });
  }

  // Compute group rank intervals so we know where group headers/footers open and close
  const groupMinRank = new Map<string, number>();
  const groupMaxRank = new Map<string, number>();
  for (const sNode of sizedNodes) {
    if (++work % 256 === 0) yield;

    const r = nodeRanks.get(sNode.doc.id) ?? 0;
    for (const gid of getGroupAncestors(sNode.doc.groupId, groupById)) {
      if (++work % 256 === 0) yield;

      groupMinRank.set(gid, Math.min(groupMinRank.get(gid) ?? Infinity, r));
      groupMaxRank.set(gid, Math.max(groupMaxRank.get(gid) ?? -Infinity, r));
    }
  }

  // Coordinate assignment
  const baseRankGap = isHorizontal ? Math.max(64, theme.rankGap) : theme.rankGap;
  const baseNodeGap = Math.max(36, theme.nodeGap);

  const placedCoords = new Map<string, { x: number; y: number }>();
  let primaryCursor = 80;

  // Find maximum transverse breadth across all layers so ranks can be optically centered
  const layerSpans: {
    readonly items: { readonly node: SizedNode; readonly offset: number }[];
    readonly totalBreadth: number;
    readonly maxPrimarySize: number;
  }[] = [];

  for (let r = 0; r <= maxRank; r++) {
    if (++work % 256 === 0) yield;

    const layer = rankLayers[r]!;
    let offset = 0;
    let maxPrimarySize = 0;
    const items: { readonly node: SizedNode; readonly offset: number }[] = [];

    for (let i = 0; i < layer.length; i++) {
      if (++work % 256 === 0) yield;

      const curr = layer[i]!;
      if (i > 0) {
        const prev = layer[i - 1]!;
        const ancPrev = new Set(getGroupAncestors(prev.doc.groupId, groupById));
        const ancCurr = new Set(getGroupAncestors(curr.doc.groupId, groupById));
        let groupBoundaryCrossings = 0;
        for (const g of ancPrev) if (!ancCurr.has(g)) groupBoundaryCrossings++;
        for (const g of ancCurr) if (!ancPrev.has(g)) groupBoundaryCrossings++;
        // If previous layer has a diamond branching to this layer, spread siblings so centers clear the diamond tips by >= 28px
        let diamondSpreadBonus = 0;
        if (r > 0 && layer.length >= 2) {
          for (const prevNode of rankLayers[r - 1] ?? []) {
            if (++work % 256 === 0) yield;

            if (prevNode.doc.shape === "diamond") {
              const diaSpan = isHorizontal ? prevNode.height : prevNode.width;
              const prevChildBreadth = isHorizontal ? prev.height : prev.width;
              const currChildBreadth = isHorizontal ? curr.height : curr.width;
              const neededGap = Math.max(0, diaSpan + 64 - (prevChildBreadth + currChildBreadth) / 2);
              if (neededGap > baseNodeGap) {
                diamondSpreadBonus = Math.max(diamondSpreadBonus, neededGap - baseNodeGap);
              }
            }
          }
        }
        offset += baseNodeGap + groupBoundaryCrossings * 32 + diamondSpreadBonus;
      }
      items.push({ node: curr, offset });
      const breadth = isHorizontal ? curr.height : curr.width;
      const primary = isHorizontal ? curr.width : curr.height;
      offset += breadth;
      if (primary > maxPrimarySize) maxPrimarySize = primary;
    }
    layerSpans.push({ items, totalBreadth: offset, maxPrimarySize });
  }

  const maxTransverseBreadth = Math.max(200, ...layerSpans.map((l) => l.totalBreadth));

  for (let r = 0; r <= maxRank; r++) {
    if (++work % 256 === 0) yield;

    // Add top header margin if any groups open at rank r
    let openingGroups = 0;
    for (const [, minR] of groupMinRank) {
      if (++work % 256 === 0) yield;

      if (minR === r) openingGroups++;
    }
    if (r === 0 && openingGroups > 0) {
      primaryCursor += openingGroups * 56;
    }

    const span = layerSpans[r]!;
    const transverseStart = Math.round((maxTransverseBreadth - span.totalBreadth) / 2) + 80;

    for (const item of span.items) {
      if (++work % 256 === 0) yield;

      const primaryPos = Math.round(
        primaryCursor + (span.maxPrimarySize - (isHorizontal ? item.node.width : item.node.height)) / 2
      );
      const transversePos = Math.round(transverseStart + item.offset);
      if (isHorizontal) {
        placedCoords.set(item.node.doc.id, { x: primaryPos, y: transversePos });
      } else {
        placedCoords.set(item.node.doc.id, { x: transversePos, y: primaryPos });
      }
    }

    if (r < maxRank) {
      let closingNext = 0;
      let openingNext = 0;
      for (const [, maxR] of groupMaxRank) {
        if (++work % 256 === 0) yield;

        if (maxR === r) closingNext++;
      }
      for (const [, minR] of groupMinRank) {
        if (++work % 256 === 0) yield;

        if (minR === r + 1) openingNext++;
      }

      // Check if any edge crossing between r and r+1 carries a label
      let maxLabelAllowance = 0;
      for (const edge of document.edges) {
        if (++work % 256 === 0) yield;

        const rA = nodeRanks.get(edge.from) ?? 0;
        const rB = nodeRanks.get(edge.to) ?? 0;
        if (Math.min(rA, rB) <= r && Math.max(rA, rB) >= r + 1) {
          if (edge.label || edge.sourceLabel || edge.targetLabel) {
            const text = edge.label ?? edge.sourceLabel ?? edge.targetLabel ?? "";
            const m = measureTextBlock(text, {
              maxWidth: theme.wrappingWidth,
              fontSize: edge.style?.fontSize ?? theme.secondaryFontSize,
              lineHeight: edge.style?.fontSize === undefined ? 16 : edge.style.fontSize * 16 / 13,
              fontFamily: uiFont(theme),
              fontWeight: edge.style?.fontWeight === undefined ? 500 : edge.style.fontWeight >= 600 ? 700 : 400
            });
            const needed = (isHorizontal ? m.width + 36 : m.height + 28);
            if (needed > maxLabelAllowance) maxLabelAllowance = needed;
          }
        }
      }

      const groupExtra = closingNext * 28 + openingNext * 58;
      const branchingDegree = Math.max(1, ...span.items.map(({ node }) => Math.max(
        incomingDegree.get(node.doc.id) ?? 0, outgoingDegree.get(node.doc.id) ?? 0
      )), ...layerSpans[r + 1]!.items.map(({ node }) => Math.max(
        incomingDegree.get(node.doc.id) ?? 0, outgoingDegree.get(node.doc.id) ?? 0
      )));
      primaryCursor += span.maxPrimarySize + Math.max(baseRankGap, branchingDegree > 4 ? (branchingDegree + 1) * 16 + 32 : baseRankGap) + groupExtra + maxLabelAllowance;
    } else {
      primaryCursor += span.maxPrimarySize;
    }
  }

  // Barycenter transverse alignment pass: align single-chain and connected nodes across adjacent ranks
  const getTransverseCenter = (id: string, size: SizedNode): number => {
    const c = placedCoords.get(id) ?? { x: 80, y: 80 };
    return isHorizontal ? c.y + size.height / 2 : c.x + size.width / 2;
  };
  const setTransverseCenter = (id: string, size: SizedNode, center: number): void => {
    const c = placedCoords.get(id) ?? { x: 80, y: 80 };
    if (isHorizontal) {
      placedCoords.set(id, { x: c.x, y: Math.round(center - size.height / 2) });
    } else {
      placedCoords.set(id, { x: Math.round(center - size.width / 2), y: c.y });
    }
  };
  const sizedById = new Map(sizedNodes.map((s) => [s.doc.id, s]));

  for (let sweep = 0; sweep < 6; sweep++) {
    if (++work % 256 === 0) yield;

    const rankOrder =
      sweep % 2 === 0
        ? Array.from({ length: maxRank + 1 }, (_, i) => i)
        : Array.from({ length: maxRank + 1 }, (_, i) => maxRank - i);

    for (const r of rankOrder) {
      if (++work % 256 === 0) yield;

      const layer = rankLayers[r]!;
      if (layer.length === 0) continue;

      const desiredCenters: number[] = layer.map((sNode) => {
        const u = sNode.doc.id;
        const neighborCenters: number[] = [];
        for (const e of document.edges) {
          if (e.from === e.to) continue;
          const otherId = e.from === u ? e.to : e.to === u ? e.from : undefined;
          if (!otherId) continue;
          const rOther = nodeRanks.get(otherId) ?? 0;
          if (Math.abs(rOther - r) === 1) {
            const otherSized = sizedById.get(otherId);
            if (otherSized) {
              const weight = otherSized.doc.groupId === sNode.doc.groupId && sNode.doc.groupId !== undefined ? 4 : 1;
              for (let w = 0; w < weight; w++) {
                neighborCenters.push(getTransverseCenter(otherId, otherSized));
              }
            }
          }
        }
        if (neighborCenters.length === 0) {
          return getTransverseCenter(u, sNode);
        }
        const sum = neighborCenters.reduce((acc, v) => acc + v, 0);
        return Math.round(sum / neighborCenters.length);
      });

      // Enforce non-overlapping transverse order and minimum gaps within rank r
      const minGaps: number[] = [];
      for (let i = 1; i < layer.length; i++) {
        if (++work % 256 === 0) yield;

        const prev = layer[i - 1]!;
        const curr = layer[i]!;
        const ancPrev = new Set(getGroupAncestors(prev.doc.groupId, groupById));
        const ancCurr = new Set(getGroupAncestors(curr.doc.groupId, groupById));
        let crossings = 0;
        for (const g of ancPrev) if (!ancCurr.has(g)) crossings++;
        for (const g of ancCurr) if (!ancPrev.has(g)) crossings++;
        const prevHalf = (isHorizontal ? prev.height : prev.width) / 2;
        const currHalf = (isHorizontal ? curr.height : curr.width) / 2;
        minGaps.push(prevHalf + currHalf + baseNodeGap + crossings * 32);
      }

      const meanBefore =
        desiredCenters.reduce((acc, v) => acc + v, 0) / desiredCenters.length;

      // Forward constraint pass
      for (let i = 1; i < layer.length; i++) {
        if (++work % 256 === 0) yield;

        const minAllowed = desiredCenters[i - 1]! + minGaps[i - 1]!;
        if (desiredCenters[i]! < minAllowed) {
          desiredCenters[i] = minAllowed;
        }
      }
      // Re-center layer around meanBefore so sibling expansion is symmetric (zero rightward drift)
      const meanAfter =
        desiredCenters.reduce((acc, v) => acc + v, 0) / desiredCenters.length;
      const centerShift = Math.round(meanBefore - meanAfter);
      for (let i = 0; i < desiredCenters.length; i++) {
        if (++work % 256 === 0) yield;

        desiredCenters[i] = desiredCenters[i]! + centerShift;
      }

      for (let i = 0; i < layer.length; i++) {
        if (++work % 256 === 0) yield;

        setTransverseCenter(layer[i]!.doc.id, layer[i]!, desiredCenters[i]!);
      }
    }
  }

  // Spine alignment pass: keep consecutive single-node ranks on a shared spine axis, while letting single-node ranks connected to a specific branch node align directly under/over that branch node
  const spineAxis = Math.round(maxTransverseBreadth / 2) + 80;
  for (let r = 0; r <= maxRank; r++) {
    if (++work % 256 === 0) yield;

    const layer = rankLayers[r]!;
    if (layer.length > 1) {
      // Check if one node in this layer connects both to a single-node previous rank and a single-node next rank (spine continuation)
      const prevSingleId = r > 0 && rankLayers[r - 1]!.length === 1 ? rankLayers[r - 1]![0]!.doc.id : undefined;
      const nextSingleId = r < maxRank && rankLayers[r + 1]!.length === 1 ? rankLayers[r + 1]![0]!.doc.id : undefined;
      let anchorIdx = -1;
      if (prevSingleId && nextSingleId) {
        const anchors = layer.filter((s) =>
          document.edges.some((e) => (e.from === prevSingleId && e.to === s.doc.id) || (e.to === prevSingleId && e.from === s.doc.id)) &&
          document.edges.some((e) => (e.from === s.doc.id && e.to === nextSingleId) || (e.to === s.doc.id && e.from === nextSingleId))
        );
        if (anchors.length === 1) anchorIdx = layer.indexOf(anchors[0]!);
      }
      if (anchorIdx >= 0) {
        const currentAnchorCenter = getTransverseCenter(layer[anchorIdx]!.doc.id, layer[anchorIdx]!);
        const delta = spineAxis - currentAnchorCenter;
        for (const item of layer) {
          if (++work % 256 === 0) yield;

          setTransverseCenter(item.doc.id, item, getTransverseCenter(item.doc.id, item) + delta);
        }
      }
    }
  }
  for (let r = 0; r <= maxRank; r++) {
    if (++work % 256 === 0) yield;

    const layer = rankLayers[r]!;
    if (layer.length === 1) {
      const onlyNode = layer[0]!;
      const adjNeighbors: SizedNode[] = [];
      for (const e of document.edges) {
        if (++work % 256 === 0) yield;

        if (e.from === e.to) continue;
        const otherId = e.from === onlyNode.doc.id ? e.to : e.to === onlyNode.doc.id ? e.from : undefined;
        if (!otherId) continue;
        const rOther = nodeRanks.get(otherId) ?? 0;
        if (Math.abs(rOther - r) === 1) {
          const otherSized = sizedById.get(otherId);
          if (otherSized && !adjNeighbors.some((n) => n.doc.id === otherId)) {
            adjNeighbors.push(otherSized);
          }
        }
      }
      const prevIsSingle = r > 0 && rankLayers[r - 1]!.length === 1;
      const nextIsSingle = r < maxRank && rankLayers[r + 1]!.length === 1;
      if (adjNeighbors.length === 1) {
        setTransverseCenter(onlyNode.doc.id, onlyNode, getTransverseCenter(adjNeighbors[0]!.doc.id, adjNeighbors[0]!));
      } else if (prevIsSingle || nextIsSingle || Math.abs(getTransverseCenter(onlyNode.doc.id, onlyNode) - spineAxis) <= 48) {
        setTransverseCenter(onlyNode.doc.id, onlyNode, spineAxis);
      }
    }
  }

  const rawSceneNodes: SceneNode[] = sizedNodes.map((s) => {
    const pos = placedCoords.get(s.doc.id) ?? { x: 80, y: 80 };
    return buildSceneNode(s, pos.x, pos.y, theme);
  });
  const rawNodesById = new Map(rawSceneNodes.map(n => [n.id, n]));

  // Build SceneGroups bottom-up (deepest nesting first)
  const groupsWithDepth = document.groups.map((g) => ({
    doc: g,
    depth: getGroupAncestors(g.id, groupById).length
  }));
  groupsWithDepth.sort((a, b) => b.depth - a.depth);

  const builtGroupById = new Map<string, SceneGroup>();
  // Separate siblings before measuring their parent, moving each subtree as a unit.
  function* separateChildren(parentId: string | undefined) {
    const groups = [...builtGroupById.values()].filter(group => group.parentId === parentId);
    if (!groups.length) return;
    const children = [...groups, ...rawSceneNodes.filter(node => node.groupId === parentId)]
      .sort((a, b) => a.x - b.x);
    for (const [i, child] of children.entries()) {
      let x = child.x;
      for (let j = 0; j < i; j++) {
        if (++work % 256 === 0) yield;
        const prior = children[j]!;
        if (rectsIntersect(prior, { ...child, x }, 24)) x = prior.x + prior.width + 24;
      }
      const dx = x - child.x;
      if (!dx) continue;
      const isGroup = "parentId" in child;
      for (const [index, node] of rawSceneNodes.entries()) {
        if (++work % 256 === 0) yield;
        if (isGroup ? !getGroupAncestors(node.groupId, groupById).includes(child.id) : node !== child) continue;
        const moved = buildSceneNode(sizedById.get(node.id)!, node.x + dx, node.y, theme);
        rawSceneNodes[index] = moved;
        rawNodesById.set(node.id, moved);
        if (!isGroup) children[i] = moved;
      }
      if (isGroup) {
        for (const group of builtGroupById.values()) {
          if (!getGroupAncestors(group.id, groupById).includes(child.id)) continue;
          const moved = { ...group, x: group.x + dx, label: { ...group.label, x: group.label.x + dx } };
          builtGroupById.set(group.id, moved);
          if (group.id === child.id) children[i] = moved;
        }
      }
    }
  }

  for (const { doc: g } of groupsWithDepth) {
    yield* separateChildren(g.id);
    if (++work % 256 === 0) yield;

    const directNodes = rawSceneNodes.filter((n) => n.groupId === g.id);
    const directSubgroups = document.groups
      .filter((child) => child.parentId === g.id)
      .map((child) => builtGroupById.get(child.id))
      .filter((child): child is SceneGroup => child !== undefined);

    let minX = Infinity;
    let minY = Infinity;
    let maxX = -Infinity;
    let maxY = -Infinity;

    for (const n of directNodes) {
      if (++work % 256 === 0) yield;

      if (n.x < minX) minX = n.x;
      if (n.y < minY) minY = n.y;
      if (n.x + n.width > maxX) maxX = n.x + n.width;
      if (n.y + n.height > maxY) maxY = n.y + n.height;
    }
    for (const sg of directSubgroups) {
      if (++work % 256 === 0) yield;

      if (sg.x < minX) minX = sg.x;
      if (sg.y < minY) minY = sg.y;
      if (sg.x + sg.width > maxX) maxX = sg.x + sg.width;
      if (sg.y + sg.height > maxY) maxY = sg.y + sg.height;
    }

    if (!Number.isFinite(minX)) {
      minX = 80;
      minY = 80;
      maxX = 200;
      maxY = 140;
    }

    const headerHeight = 32;
    const marginSide = 22;
    const marginTopInner = 22;
    const marginBottom = 22;
    const labelWidth = measureLineWidth(g.label, 12, uiFont(theme), 600);

    const naturalSpanW = Math.round(maxX - minX + marginSide * 2);
    const minHeaderClearanceW = snapTo8(labelWidth * 2.3 + 56);
    let gWidth = Math.max(minHeaderClearanceW, naturalSpanW);
    const centerX = (minX + maxX) / 2;
    let gx = Math.round(centerX - gWidth / 2);
    const gy = Math.round(minY - headerHeight - marginTopInner);
    const gHeight = Math.round(maxY - minY + headerHeight + marginTopInner + marginBottom);

    // Reserve title space before routing connectors that enter through the header.
    let firstEntry = Infinity;
    for (const edge of document.edges) {
      if (++work % 256 === 0) yield;
      const source = rawNodesById.get(edge.from);
      const target = rawNodesById.get(edge.to);
      if (source && target && source.y + source.height <= gy + headerHeight
        && !getGroupAncestors(source.groupId, groupById).includes(g.id)
        && getGroupAncestors(target.groupId, groupById).includes(g.id)) {
        firstEntry = Math.min(firstEntry, target.x + target.width / 2);
      }
    }
    const titleLeft = Math.min(gx, Math.floor(firstEntry - labelWidth - 40));
    gWidth += gx - titleLeft;
    gx = titleLeft;

    builtGroupById.set(g.id, {
      id: g.id,
      parentId: g.parentId,
      kind: g.kind,
      x: gx,
      y: gy,
      width: gWidth,
      height: gHeight,
      rx: 12,
      fill: theme.groupSurface,
      headerFill: theme.groupHeaderSurface,
      headerHeight,
      stroke: theme.groupBorder,
      strokeWidth: 1.25,
      label: {
        text: g.label,
        width: labelWidth,
        x: gx + 16,
        y: gy + 21,
        fontSize: 12,
        fontWeight: 600,
        fontFamily: uiFont(theme),
        color: theme.text,
        align: "left"
      }
    });
  }

  yield* separateChildren(undefined);

  // Order groups outer-to-inner so parent backgrounds paint before child subgraphs
  const orderedGroups = groupsWithDepth
    .slice()
    .sort((a, b) => a.depth - b.depth)
    .map((item) => builtGroupById.get(item.doc.id)!)
    .filter(Boolean);


  // Route edges
  const routeEdges = () => routeGraphEdgesSteps(
    document.edges,
    rawSceneNodes,
    orderedGroups,
    document.direction,
    theme,
    nodeRanks,
    budget
  );
  const rawEdges = [...(yield* routeEdges())];

  // Return lanes are chosen outside existing boxes. Enclose them after routing,
  // propagating the new bounds from inner states to their parents.
  let expanded = false;
  for (let i = orderedGroups.length - 1; i >= 0; i--) {
    const group = orderedGroups[i]!;
    if (group.kind !== "compositeState") continue;
    let left = group.x, top = group.y;
    let right = left + group.width, bottom = top + group.height;
    const include = (x: number, y: number, width = 0, height = 0) => {
      left = Math.min(left, x - 16);
      top = Math.min(top, y - group.headerHeight - 16);
      right = Math.max(right, x + width + 16);
      bottom = Math.max(bottom, y + height + 16);
    };
    for (const child of orderedGroups) {
      if (child.parentId === group.id) include(child.x, child.y, child.width, child.height);
    }
    for (const edge of rawEdges) {
      if (++work % 256 === 0) yield;
      if (rawNodesById.get(edge.from)?.groupId !== group.id ||
          rawNodesById.get(edge.to)?.groupId !== group.id) continue;
      for (const point of edge.points) include(point.x, point.y);
      const pill = edge.labelPill;
      if (pill) include(pill.x, pill.y, pill.width, pill.height);
    }
    if (left === group.x && top === group.y && right === group.x + group.width && bottom === group.y + group.height) continue;
    expanded = true;
    orderedGroups[i] = {
      ...group, x: left, y: top, width: right - left, height: bottom - top,
      label: { ...group.label, x: left + 16, y: top + 21 }
    };
  }

  // Reattach transitions to the resized perimeter without moving the return
  // lanes outside the composite again.
  if (expanded && rawEdges.some(edge => rawNodesById.get(edge.from)?.groupId !== rawNodesById.get(edge.to)?.groupId)) {
    const routes = new Map((yield* routeEdges()).map(edge => [edge.id, edge]));
    for (const [index, edge] of rawEdges.entries()) {
      if (rawNodesById.get(edge.from)?.groupId !== rawNodesById.get(edge.to)?.groupId) {
        rawEdges[index] = routes.get(edge.id)!;
      }
    }
  }

  // Ensure no vertical edge segment crosses a group's header title text
  for (let gi = 0; gi < orderedGroups.length; gi++) {
    if (++work % 256 === 0) yield;

    const g = orderedGroups[gi]!;
    let lx = g.label.x;
    const lw = g.label.width;
    for (const edge of rawEdges) {
      if (++work % 256 === 0) yield;

      for (let k = 0; k + 1 < edge.points.length; k++) {
        if (++work % 256 === 0) yield;

        const p1 = edge.points[k]!;
        const p2 = edge.points[k + 1]!;
        if (Math.abs(p1.x - p2.x) < 1.5) {
          const sx = p1.x;
          const minY = Math.min(p1.y, p2.y);
          const maxY = Math.max(p1.y, p2.y);
          if (minY <= g.y + g.headerHeight && maxY >= g.y && sx >= lx - 8 && sx <= lx + lw + 8) {
            lx = Math.round(sx + 14);
          }
        }
      }
    }
    if (lx !== g.label.x) {
      orderedGroups[gi] = { ...g, label: { ...g.label, x: lx } };
    }
  }

  // Place notes next to target nodes without overlapping any node or group header
  const rawNotes: SceneNote[] = [];
  const leaders: DocumentEdge[] = [];
  for (const note of document.notes) {
    if (++work % 256 === 0) yield;

    const measured = measureTextBlock(note.text, {
      maxWidth: theme.wrappingWidth,
      fontSize: theme.secondaryFontSize,
      lineHeight: 16,
      fontFamily: uiFont(theme),
      fontWeight: 500
    });
    const nw = Math.max(96, snapTo8(measured.width + 28));
    const nh = Math.max(36, snapTo8(measured.height + 16));
    const targetNode = rawSceneNodes.find((n) => n.id === note.targetIds[0]);
    let nx = targetNode ? targetNode.x + targetNode.width + 32 : 80;
    const ny = targetNode ? targetNode.y : 80;
    if (note.position === "left" && targetNode) {
      nx = targetNode.x - nw - 32;
    }
    const stepDir = note.position === "left" ? -36 : 36;
    const noteCollides = (cx: number, cy: number): boolean => {
      const box = { x: cx, y: cy, width: nw, height: nh };
      if (rawSceneNodes.some((n) => rectsIntersect(box, n, 24))) return true;
      if (rawNotes.some((other) => rectsIntersect(box, other, 16))) return true;
      if (
        orderedGroups.some((g) =>
          rectsIntersect(box, { x: g.x, y: g.y, width: g.width, height: g.headerHeight }, 10)
        )
      ) {
        return true;
      }
      for (const e of rawEdges) {
        if (e.labelPill && rectsIntersect(box, e.labelPill, 12)) return true;
        for (let k = 0; k + 1 < e.points.length; k++) {
          const p1 = e.points[k]!;
          const p2 = e.points[k + 1]!;
          const segBox = {
            x: Math.min(p1.x, p2.x),
            y: Math.min(p1.y, p2.y),
            width: Math.max(1, Math.abs(p2.x - p1.x)),
            height: Math.max(1, Math.abs(p2.y - p1.y))
          };
          if (rectsIntersect(box, segBox, 12)) return true;
        }
      }
      return false;
    };
    while (noteCollides(nx, ny)) {
      if (++work % 256 === 0) yield;

      nx += stepDir;
    }
    if (document.family === "class" && targetNode) {
      leaders.push({
        id: note.id + "_leader", from: targetNode.id, to: note.id,
        lineStyle: "dotted", startMarker: "none", endMarker: "none"
      });
    }
    rawNotes.push({
      id: note.id,
      x: nx,
      y: ny,
      width: nw,
      height: nh,
      rx: 6,
      fill: theme.noteSurface,
      stroke: theme.noteBorder,
      shadow: true,
      lines: measured.lines.map((l, idx) => ({
        text: l.text,
        width: l.width,
        x: nx + nw / 2,
        y: ny + nh / 2 - (measured.lines.length - 1) * 8 + theme.secondaryFontSize * 0.3 + idx * 16,
        fontSize: theme.secondaryFontSize,
        fontWeight: 500,
        fontFamily: uiFont(theme),
        color: theme.noteText,
        align: "center"
      }))
    });
  }

  if (leaders.length) {
    const noteBoxes: SceneNode[] = rawNotes.map(note => ({
      ...note, shape: "rect", strokeWidth: 1, dividers: [], badges: []
    }));
    rawEdges.push(...(yield* routeGraphEdgesSteps(
      leaders, [...rawSceneNodes, ...noteBoxes], orderedGroups, "LR", theme, new Map(), budget
    )));
  }

  // Expand each reserved box only after parent placement and routing are complete.
  for (const [id, { scene, groupId }] of localScenes) {
    const index = rawSceneNodes.findIndex(node => node.id === id);
    const box = rawSceneNodes[index]!;
    const dx = box.x, dy = box.y;
    rawSceneNodes.splice(index, 1, ...scene.nodes.map(node => ({
      ...node, groupId: node.groupId ?? groupId, x: node.x + dx, y: node.y + dy,
      lines: node.lines.map(line => ({ ...line, x: line.x + dx, y: line.y + dy })),
      dividers: node.dividers.map(divider => ({ ...divider, x1: divider.x1 + dx, x2: divider.x2 + dx, y1: divider.y1 + dy, y2: divider.y2 + dy })),
      badges: node.badges.map(badge => ({ ...badge, x: badge.x + dx, y: badge.y + dy, text: { ...badge.text, x: badge.text.x + dx, y: badge.text.y + dy } }))
    })));
    orderedGroups.push(...scene.groups.map(group => ({ ...group, parentId: group.parentId ?? groupId, x: group.x + dx, y: group.y + dy, label: { ...group.label, x: group.label.x + dx, y: group.label.y + dy } })));
    rawEdges.push(...scene.edges.map(edge => shiftEdge(edge, dx, dy)));
  }
  document = originalDocument;

  // Compute global bounding box across all elements and normalize to [padding, ...]
  let minSceneX = Infinity;
  let minSceneY = Infinity;
  let maxSceneX = -Infinity;
  let maxSceneY = -Infinity;

  const includeRect = (x: number, y: number, w: number, h: number): void => {
    if (x < minSceneX) minSceneX = x;
    if (y < minSceneY) minSceneY = y;
    if (x + w > maxSceneX) maxSceneX = x + w;
    if (y + h > maxSceneY) maxSceneY = y + h;
  };

  for (const n of rawSceneNodes) includeRect(n.x, n.y, n.width, n.height);
  for (const g of orderedGroups) includeRect(g.x, g.y, g.width, g.height);
  for (const note of rawNotes) includeRect(note.x, note.y, note.width, note.height);
  for (const e of rawEdges) {
    if (++work % 256 === 0) yield;

    for (const pt of e.points) includeRect(pt.x - 4, pt.y - 4, 8, 8);
    if (e.labelPill) includeRect(e.labelPill.x, e.labelPill.y, e.labelPill.width, e.labelPill.height);
    if (e.sourceLabelPill)
      includeRect(
        e.sourceLabelPill.x,
        e.sourceLabelPill.y,
        e.sourceLabelPill.width,
        e.sourceLabelPill.height
      );
    if (e.targetLabelPill)
      includeRect(
        e.targetLabelPill.x,
        e.targetLabelPill.y,
        e.targetLabelPill.width,
        e.targetLabelPill.height
      );
  }

  if (!Number.isFinite(minSceneX)) {
    minSceneX = 0;
    minSceneY = 0;
    maxSceneX = 120;
    maxSceneY = 80;
  }

  const pad = theme.padding;
  const shiftX = Math.round(pad - minSceneX);
  const shiftY = Math.round(pad - minSceneY);

  const nodesById = new Map(document.nodes.map(node => [node.id, node]));
  const stylesById = new Map(document.nodes.map(node => [node.id, node.style]));
  const finalNodes: SceneNode[] = rawSceneNodes.map((n) => ({
    ...n,
    href: nodesById.get(n.id)?.href,
    classes: nodesById.get(n.id)?.classes,
    icon: nodesById.get(n.id)?.icon,
    fill: stylesById.get(n.id)?.fill ?? n.fill,
    fillOpacity: stylesById.get(n.id)?.fillOpacity,
    stroke: stylesById.get(n.id)?.stroke ?? n.stroke,
    strokeWidth: stylesById.get(n.id)?.strokeWidth ?? n.strokeWidth,
    strokeOpacity: stylesById.get(n.id)?.strokeOpacity ?? n.strokeOpacity,
    opacity: stylesById.get(n.id)?.opacity ?? n.opacity,
    strokeDasharray: stylesById.get(n.id)?.strokeDasharray,
    x: n.x + shiftX,
    y: n.y + shiftY,
    lines: n.lines.map((l) => {
      const style = stylesById.get(n.id);
      const fill = n.headerHeight && l.y < n.y + n.headerHeight ? n.headerFill! : style?.fill;
      const color = style?.color ?? (style?.fill && fill ? readableTextColor(l.color, fill, theme.canvas, style.fillOpacity) : l.color);
      return { ...l, color, fontStyle: style?.fontStyle ?? l.fontStyle, x: l.x + shiftX, y: l.y + shiftY };
    }),
    dividers: n.dividers.map((d) => ({
      ...d,
      x1: d.x1 + shiftX,
      y1: d.y1 + shiftY,
      x2: d.x2 + shiftX,
      y2: d.y2 + shiftY
    })),
    badges: n.badges.map((b) => ({
      ...b,
      x: b.x + shiftX,
      y: b.y + shiftY,
      text: { ...b.text, x: b.text.x + shiftX, y: b.text.y + shiftY }
    }))
  }));

  const finalGroups: SceneGroup[] = orderedGroups.map((g) => ({
    ...g,
    x: g.x + shiftX,
    y: g.y + shiftY,
    label: { ...g.label, x: g.label.x + shiftX, y: g.label.y + shiftY }
  }));

  const edgeStylesById = new Map(document.edges.map(edge => [edge.id, edge.style]));
  const finalEdges: SceneEdge[] = rawEdges.map((e) => {
    const style = edgeStylesById.get(e.id);
    const shifted = shiftEdge(e, shiftX, shiftY);
    return { ...shifted, strokeOpacity: style?.strokeOpacity ?? shifted.strokeOpacity, fillOpacity: style?.fillOpacity, opacity: style?.opacity ?? shifted.opacity, strokeDasharray: style?.strokeDasharray, stroke: style?.stroke ?? shifted.stroke, strokeWidth: style?.strokeWidth ?? shifted.strokeWidth,
      labelPill: shifted.labelPill && style ? { ...shifted.labelPill, lines: shifted.labelPill.lines.map(line => ({ ...line, color: style.color ?? line.color, fontStyle: style.fontStyle ?? line.fontStyle })) } : shifted.labelPill,
      startMarker: shifted.startMarker && style?.stroke ? { ...shifted.startMarker, stroke: style.stroke, fill: shifted.startMarker.fill === shifted.stroke ? style.stroke : shifted.startMarker.fill } : shifted.startMarker,
      endMarker: shifted.endMarker && style?.stroke ? { ...shifted.endMarker, stroke: style.stroke, fill: shifted.endMarker.fill === shifted.stroke ? style.stroke : shifted.endMarker.fill } : shifted.endMarker
    };
  });
  const finalNotes: SceneNote[] = rawNotes.map((note) => ({
    ...note,
    x: note.x + shiftX,
    y: note.y + shiftY,
    lines: note.lines.map((l) => ({ ...l, x: l.x + shiftX, y: l.y + shiftY }))
  }));

  const naturalWidth = Math.ceil(maxSceneX - minSceneX + pad * 2);
  const naturalHeight = Math.ceil(maxSceneY - minSceneY + pad * 2);


  return {
    family: document.family,
    direction: document.direction,
    width: naturalWidth,
    height: naturalHeight,
    viewBox: { x: 0, y: 0, width: naturalWidth, height: naturalHeight },
    naturalBounds: { width: naturalWidth, height: naturalHeight },
    padding: pad,
    theme,
    backgroundColor,
    title: document.title,
    description: document.description,
    groups: finalGroups,
    lifelines: [],
    activations: [],
    edges: finalEdges,
    nodes: finalNodes,
    notes: finalNotes
  };
}

export function layoutGraphDocument(document: MermaidDocument, options?: MermaidLayoutOptions): MermaidScene {
  return drainWork(layoutGraphDocumentSteps(document, options));
}
