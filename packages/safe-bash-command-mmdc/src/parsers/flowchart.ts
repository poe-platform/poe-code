import { parseDocument } from "yaml";
import { flowchartShapeNames } from "../flowchart-shapes.js";
import { drainWork } from "../work.js";
import { interactionHref, parseDiagramStyle } from "../styles.js";
import {
  MermaidBudget,
  MermaidError,
  type DiagramStyle,
  type DocumentEdge,
  type DocumentGroup,
  type DocumentNode,
  type EdgeLineStyle,
  type EdgeMarkerKind,
  type FlowDirection,
  type MermaidDocument,
  type MermaidSourceSpan,
  type NodeShape
} from "../contracts.js";
import {
  checkSafeLabelText,
  isAsciiWhitespace,
  isIdentifierChar,
  unquoteText,
  type ScannedStatement
} from "../scanner.js";

const VALID_DIRECTIONS: readonly FlowDirection[] = ["TB", "TD", "BT", "LR", "RL"];

// Longest match first; shared by identifier scanning and edge parsing.
const FLOWCHART_EDGE_OPERATORS: readonly {
  readonly token: string;
  readonly style: EdgeLineStyle;
  readonly start: EdgeMarkerKind;
  readonly end: EdgeMarkerKind;
}[] = [
  { token: "<-.->", style: "dotted", start: "arrow", end: "arrow" },
  { token: "<-->", style: "solid", start: "arrow", end: "arrow" },
  { token: "<==>", style: "thick", start: "arrow", end: "arrow" },
  { token: "-..->", style: "dotted", start: "none", end: "arrow" },
  { token: "-.->", style: "dotted", start: "none", end: "arrow" },
  { token: "--->", style: "solid", start: "none", end: "arrow" },
  { token: "===>", style: "thick", start: "none", end: "arrow" },
  { token: "-.-", style: "dotted", start: "none", end: "none" },
  { token: "-->", style: "solid", start: "none", end: "arrow" },
  { token: "---", style: "solid", start: "none", end: "none" },
  { token: "==>", style: "thick", start: "none", end: "arrow" },
  { token: "===", style: "thick", start: "none", end: "none" },
  { token: "--x", style: "solid", start: "none", end: "cross" },
  { token: "--o", style: "solid", start: "none", end: "openArrow" }
];

const FLOWCHART_NODE_BRACKETS: readonly [string, string, NodeShape][] = [
  ["(((", ")))", "dbl-circ"], ["([", "])", "stadium"], ["((", "))", "circle"],
  ["[(", ")]", "cylinder"], ["[[", "]]", "subroutine"], ["{{", "}}", "hexagon"],
  [">", "]", "odd"], ["[", "]", "rect"], ["(", ")", "rounded"], ["{", "}", "diamond"]
];

interface ParsedNodeRef {
  readonly classes?: readonly string[];
  readonly id: string;
  readonly label?: string | undefined;
  readonly shape?: NodeShape | undefined;
  readonly accent?: boolean | undefined;
  readonly span: MermaidSourceSpan;
}

interface ParsedEdgeOp {
  readonly lineStyle: EdgeLineStyle;
  readonly startMarker: EdgeMarkerKind;
  readonly endMarker: EdgeMarkerKind;
  readonly label?: string | undefined;
  readonly nextPos: number;
}

function skipWs(text: string, pos: number): number {
  let i = pos;
  while (i < text.length && isAsciiWhitespace(text[i]!)) i++;
  return i;
}

function readWord(text: string, pos: number): { word: string; nextPos: number } {
  let i = pos;
  while (i < text.length && !isAsciiWhitespace(text[i]!)) i++;
  return { word: text.slice(pos, i), nextPos: i };
}

function readBalancedBracket(
  text: string,
  openPos: number,
  openSeq: string,
  closeSeq: string,
  span: MermaidSourceSpan
): { content: string; nextPos: number } {
  let i = openPos + openSeq.length;
  let inQuote: '"' | "'" | null = null;
  const contentStart = i;
  while (i < text.length) {
    const ch = text[i]!;
    if (inQuote !== null) {
      if (ch === "\\" && i + 1 < text.length) {
        i += 2;
        continue;
      }
      if (ch === inQuote) inQuote = null;
      i++;
      continue;
    }
    if (ch === '"' || (ch === "'" && !isIdentifierChar(text[i - 1] ?? ""))) {
      inQuote = ch;
      i++;
      continue;
    }
    if (text.startsWith(closeSeq, i)) {
      return {
        content: text.slice(contentStart, i),
        nextPos: i + closeSeq.length
      };
    }
    i++;
  }
  throw new MermaidError("E_SYNTAX", `Unclosed node shape '${openSeq}...${closeSeq}'`, { span });
}

function parseSingleNodeRef(
  text: string,
  startPos: number,
  stmt: ScannedStatement,
  budget: MermaidBudget
): { node: ParsedNodeRef; nextPos: number } {
  const pos = skipWs(text, startPos);
  let i = pos;
  while (i < text.length && isIdentifierChar(text[i]!)) {
    if (text[i] === "-" && FLOWCHART_EDGE_OPERATORS.some(operator => text.startsWith(operator.token, i))) break;
    i++;
  }
  if (i === pos) {
    throw new MermaidError(
      "E_SYNTAX",
      `Expected node identifier at '${text.slice(pos, pos + 16)}'`,
      {
        span: {
          offset: stmt.offset + pos,
          line: stmt.line,
          column: stmt.column + pos
        }
      }
    );
  }
  const id = text.slice(pos, i);
  const span: MermaidSourceSpan = {
    offset: stmt.offset + pos,
    line: stmt.line,
    column: stmt.column + pos,
    length: id.length
  };

  let shape: NodeShape | undefined;
  let accent: boolean | undefined;
  let rawLabel: string | undefined;
  let metadataLabel = false;

  if (text.startsWith("[/", i) || text.startsWith("[\\", i)) {
    const opening = text[i + 1];
    const res = readBalancedBracket(text, i, text.slice(i, i + 2), "]", span);
    const closing = res.content.at(-1);
    if (closing !== "/" && closing !== "\\") throw new MermaidError("E_SYNTAX", "Missing slanted node closing delimiter", { span });
    shape = opening === "/" ? closing === "/" ? "lean-r" : "trap-b" : closing === "/" ? "trap-t" : "lean-l";
    rawLabel = res.content.slice(0, -1);
    i = res.nextPos;
  }
  for (const [open, close, candidate] of FLOWCHART_NODE_BRACKETS) {
    if (shape !== undefined) break;
    if (!text.startsWith(open, i)) continue;
    const res = readBalancedBracket(text, i, open, close, span);
    shape = candidate;
    accent = ["stadium", "circle", "cylinder", "hexagon", "diamond"].includes(shape);
    rawLabel = res.content;
    i = res.nextPos;
    break;
  }

  i = skipWs(text, i);
  if (text.startsWith("@{", i)) {
    const res = readBalancedBracket(text, i, "@{", "}", span);
    const metadata = parseDocument(`{${res.content}}`);
    if (metadata.errors.length) throw new MermaidError("E_SYNTAX", metadata.errors[0]!.message, { span });
    let value: unknown;
    try { value = metadata.toJS({ maxAliasCount: 0 }); }
    catch { throw new MermaidError("E_SYNTAX", "Invalid node metadata", { span }); }
    if (!value || typeof value !== "object" || Array.isArray(value)) throw new MermaidError("E_SYNTAX", "Node metadata must be a mapping", { span });
    const attrs = value as Record<string, unknown>;
    for (const key of Object.keys(attrs)) {
      if (key !== "shape" && key !== "label") throw new MermaidError("E_UNSUPPORTED", `Unsupported node metadata '${key}'`, { span });
    }
    if (Object.hasOwn(attrs, "shape")) {
      if (typeof attrs.shape !== "string" || !flowchartShapeNames.has(attrs.shape)) throw new MermaidError("E_SYNTAX", `Unknown flowchart shape '${String(attrs.shape)}'`, { span });
      shape = flowchartShapeNames.get(attrs.shape)!;
    }
    if (attrs.label !== undefined) {
      if (typeof attrs.label !== "string" && typeof attrs.label !== "number" && typeof attrs.label !== "boolean") throw new MermaidError("E_SYNTAX", "Node label must be a scalar", { span });
      rawLabel = String(attrs.label);
      metadataLabel = true;
    }
    i = res.nextPos;
  }

  const classes: string[] = [];
  if (text.startsWith(":::", i)) {
    i += 3;
    const start = i;
    while (i < text.length && (isIdentifierChar(text[i]!) || text[i] === ",")) {
      if (FLOWCHART_EDGE_OPERATORS.some(operator => text.startsWith(operator.token, i))) break;
      i++;
    }
    classes.push(...text.slice(start, i).split(",").filter(Boolean));
    if (!classes.length) throw new MermaidError("E_SYNTAX", "Missing inline class name", { span });
  }
  const label =
    rawLabel !== undefined
      ? checkSafeLabelText(metadataLabel ? rawLabel : unquoteText(rawLabel), budget, span)
      : undefined;

  return {
    node: { id, label, shape, accent, classes, span },
    nextPos: i
  };
}

function parseNodeGroup(
  text: string,
  startPos: number,
  stmt: ScannedStatement,
  budget: MermaidBudget
): { nodes: readonly ParsedNodeRef[]; nextPos: number } {
  const nodes: ParsedNodeRef[] = [];
  let cursor = startPos;
  while (true) {
    const single = parseSingleNodeRef(text, cursor, stmt, budget);
    nodes.push(single.node);
    cursor = skipWs(text, single.nextPos);
    if (text[cursor] === "&") {
      cursor = skipWs(text, cursor + 1);
      continue;
    }
    break;
  }
  return { nodes, nextPos: cursor };
}

function tryParseEdgeOp(
  text: string,
  startPos: number,
  stmt: ScannedStatement,
  budget: MermaidBudget
): ParsedEdgeOp | undefined {
  const pos = skipWs(text, startPos);
  if (pos >= text.length) return undefined;

  const rest = text.slice(pos);
  const span: MermaidSourceSpan = {
    offset: stmt.offset + pos,
    line: stmt.line,
    column: stmt.column + pos
  };

  let lineStyle: EdgeLineStyle | undefined;
  let startMarker: EdgeMarkerKind = "none";
  let endMarker: EdgeMarkerKind = "none";
  let opLen = 0;
  let inlineLabel: string | undefined;

  // Check standard fixed edge operators (longest match first)

  for (const candidate of FLOWCHART_EDGE_OPERATORS) {
    if (rest.startsWith(candidate.token)) {
      lineStyle = candidate.style;
      startMarker = candidate.start;
      endMarker = candidate.end;
      opLen = candidate.token.length;
      break;
    }
  }

  // Check inline labeled edge operators:
  // -- label --> or -- label ---
  // -. label .-> or -. label -.-
  // == label ==> or == label ===
  if (lineStyle === undefined) {
    if (rest.startsWith("-.")) {
      const closeArrow = rest.indexOf(".->", 2);
      const closeLine = rest.indexOf("-.-", 2);
      const closeIdx =
        closeArrow >= 0 && (closeLine < 0 || closeArrow < closeLine) ? closeArrow : closeLine;
      if (closeIdx >= 2) {
        lineStyle = "dotted";
        endMarker = closeIdx === closeArrow ? "arrow" : "none";
        inlineLabel = unquoteText(rest.slice(2, closeIdx));
        opLen = closeIdx + 3;
      }
    } else if (rest.startsWith("--")) {
      const closeArrow = rest.indexOf("-->", 2);
      const closeLine = rest.indexOf("---", 2);
      const closeIdx =
        closeArrow >= 0 && (closeLine < 0 || closeArrow < closeLine) ? closeArrow : closeLine;
      if (closeIdx >= 2) {
        lineStyle = "solid";
        endMarker = closeIdx === closeArrow ? "arrow" : "none";
        inlineLabel = unquoteText(rest.slice(2, closeIdx));
        opLen = closeIdx + 3;
      }
    } else if (rest.startsWith("==")) {
      const closeArrow = rest.indexOf("==>", 2);
      const closeLine = rest.indexOf("===", 2);
      const closeIdx =
        closeArrow >= 0 && (closeLine < 0 || closeArrow < closeLine) ? closeArrow : closeLine;
      if (closeIdx >= 2) {
        lineStyle = "thick";
        endMarker = closeIdx === closeArrow ? "arrow" : "none";
        inlineLabel = unquoteText(rest.slice(2, closeIdx));
        opLen = closeIdx + 3;
      }
    }
  }

  if (lineStyle === undefined) {
    return undefined;
  }

  let cursor = skipWs(text, pos + opLen);
  let label = inlineLabel;

  // Check for pipe label |...|
  if (text[cursor] === "|") {
    const closePipe = text.indexOf("|", cursor + 1);
    if (closePipe < 0) {
      throw new MermaidError("E_SYNTAX", "Unclosed edge label pipe '|'", { span });
    }
    label = unquoteText(text.slice(cursor + 1, closePipe));
    cursor = closePipe + 1;
  }

  if (label !== undefined) {
    label = checkSafeLabelText(label, budget, span);
  }

  return {
    lineStyle,
    startMarker,
    endMarker,
    label,
    nextPos: cursor
  };
}

export function* parseFlowchartSteps(
  statements: readonly ScannedStatement[],
  budget: MermaidBudget
): Generator<void, MermaidDocument, void> {
  yield;

  let work = 0;

  const headerStmt = statements[0]!;
  const headerText = headerStmt.text;
  const firstWord = readWord(headerText, 0);
  const keyword = firstWord.word;
  if (keyword !== "flowchart" && keyword !== "graph") {
    throw new MermaidError("E_SYNTAX", `Expected 'flowchart' or 'graph', got '${keyword}'`, {
      span: { offset: headerStmt.offset, line: headerStmt.line, column: headerStmt.column }
    });
  }

  let direction: FlowDirection = "TB";
  const afterKw = skipWs(headerText, firstWord.nextPos);
  if (afterKw < headerText.length) {
    const dirWord = readWord(headerText, afterKw);
    if (!VALID_DIRECTIONS.includes(dirWord.word as FlowDirection)) {
      throw new MermaidError(
        "E_SYNTAX",
        `Invalid flowchart direction '${dirWord.word}'. Supported: TB, TD, BT, LR, RL`,
        {
          span: {
            offset: headerStmt.offset + afterKw,
            line: headerStmt.line,
            column: headerStmt.column + afterKw
          }
        }
      );
    }
    direction = dirWord.word as FlowDirection;
    const trailing = skipWs(headerText, dirWord.nextPos);
    if (trailing < headerText.length) {
      throw new MermaidError(
        "E_SYNTAX",
        `Unexpected tokens after flowchart header: '${headerText.slice(trailing)}'`,
        {
          span: {
            offset: headerStmt.offset + trailing,
            line: headerStmt.line,
            column: headerStmt.column + trailing
          }
        }
      );
    }
  }

  const nodeMap = new Map<string, DocumentNode>();
  const groups: DocumentGroup[] = [];
  const edges: DocumentEdge[] = [];
  const groupStack: string[] = [];
  let title: string | undefined;
  let description: string | undefined;
  let autoGroupCounter = 0;

  const upsertNode = (ref: ParsedNodeRef): void => {
    const currentGroup = groupStack[groupStack.length - 1];
    if (ref.classes?.length) {
      const assigned = classAssignments.get(ref.id) ?? new Set<string>();
      for (const name of ref.classes) assigned.add(name);
      classAssignments.set(ref.id, assigned);
    }
    const existing = nodeMap.get(ref.id);
    if (!existing) {
      budget.chargeNodes(1);
      nodeMap.set(ref.id, {
        id: ref.id,
        label: ref.label ?? ref.id,
        shape: ref.shape ?? "rect",
        groupId: currentGroup,
        accent: ref.accent,
        span: ref.span
      });
    } else {
      nodeMap.set(ref.id, {
        id: existing.id,
        label: ref.label ?? existing.label,
        shape: ref.shape ?? existing.shape,
        groupId: existing.groupId ?? currentGroup,
        accent: ref.accent ?? existing.accent,
        span: existing.span ?? ref.span
      });
    }
  };

  const hrefs = new Map<string, string>();
  const classDefinitions = new Map<string, DiagramStyle>();
  const classAssignments = new Map<string, Set<string>>();
  const nodeStyles = new Map<string, DiagramStyle>();
  const edgeStyles = new Map<string, DiagramStyle>();
  for (let sIdx = 1; sIdx < statements.length; sIdx++) {
    if (++work % 256 === 0) yield;

    const stmt = statements[sIdx]!;
    const text = stmt.text;
    const span: MermaidSourceSpan = {
      offset: stmt.offset,
      line: stmt.line,
      column: stmt.column
    };

    const { word: kw, nextPos: afterKwPos } = readWord(text, 0);

    if (kw === "classDef" || kw === "class" || kw === "style" || kw === "linkStyle") {
      const rest = text.slice(afterKwPos).trim();
      const target = readWord(rest, 0);
      const value = rest.slice(target.nextPos).trim();
      if (!target.word || !value) throw new MermaidError("E_SYNTAX", `Missing ${kw} declaration`, { span });
      if (kw === "class") {
        for (const id of target.word.split(",")) {
          const assigned = classAssignments.get(id) ?? new Set<string>();
          for (const name of value.split(",")) assigned.add(name.trim());
          classAssignments.set(id, assigned);
        }
      } else {
        const style = parseDiagramStyle(value);
        const table = kw === "classDef" ? classDefinitions : kw === "style" ? nodeStyles : edgeStyles;
        for (const id of target.word.split(",")) table.set(id, { ...table.get(id), ...style });
      }
      continue;
    }
    if (kw === "click" || kw === "callback") {
      // Static renderers accept interaction declarations without evaluating callbacks.
      checkSafeLabelText(text, budget, span);
      if (kw === "click") {
        const rest = text.slice(afterKwPos).trim(), target = readWord(rest, 0);
        const href = interactionHref(rest.slice(target.nextPos));
        if (href !== undefined) hrefs.set(target.word, href);
      }
      continue;
    }

    if (kw === "accTitle:" || kw === "title") {
      title = checkSafeLabelText(unquoteText(text.slice(afterKwPos)), budget, span);
      continue;
    }

    if (kw === "accDescr:") {
      description = checkSafeLabelText(unquoteText(text.slice(afterKwPos)), budget, span);
      continue;
    }

    if (kw === "direction") {
      const dirArg = text.slice(afterKwPos).trim();
      if (!VALID_DIRECTIONS.includes(dirArg as FlowDirection)) {
        throw new MermaidError("E_SYNTAX", `Invalid direction '${dirArg}'`, { span });
      }
      if (groupStack.length === 0) {
        direction = dirArg as FlowDirection;
      } else {
        const index = groups.findIndex(group => group.id === groupStack[groupStack.length - 1]);
        groups[index] = { ...groups[index]!, direction: dirArg as FlowDirection };
      }
      continue;
    }

    if (kw === "subgraph") {
      const rest = text.slice(afterKwPos).trim();
      if (!rest) {
        throw new MermaidError("E_SYNTAX", "Subgraph declaration requires an identifier or title", {
          span
        });
      }
      let sgId: string;
      let sgLabel: string;
      if (rest.startsWith('"') || rest.startsWith("'")) {
        autoGroupCounter++;
        sgId = `subgraph_${autoGroupCounter}`;
        sgLabel = checkSafeLabelText(unquoteText(rest), budget, span);
      } else {
        const bracketIdx = rest.indexOf("[");
        if (bracketIdx > 0 && rest.endsWith("]")) {
          sgId = rest.slice(0, bracketIdx).trim();
          sgLabel = checkSafeLabelText(
            unquoteText(rest.slice(bracketIdx + 1, -1)),
            budget,
            span
          );
        } else {
          const w = readWord(rest, 0);
          sgId = w.word;
          const tail = rest.slice(w.nextPos).trim();
          sgLabel = checkSafeLabelText(
            tail.length > 0 ? unquoteText(tail) : sgId,
            budget,
            span
          );
        }
      }
      const parentId = groupStack[groupStack.length - 1];
      groupStack.push(sgId);
      budget.enterDepth(groupStack.length);
      groups.push({
        id: sgId,
        label: sgLabel,
        parentId,
        kind: "subgraph",
        span
      });
      continue;
    }

    if (kw === "end") {
      const trailing = text.slice(afterKwPos).trim();
      if (trailing.length > 0) {
        throw new MermaidError("E_SYNTAX", `Unexpected tokens after 'end': '${trailing}'`, {
          span
        });
      }
      if (groupStack.length === 0) {
        throw new MermaidError("E_SYNTAX", "Unexpected 'end' without matching 'subgraph'", {
          span
        });
      }
      groupStack.pop();
      continue;
    }

    // Parse node(s) and optional chained edges
    const firstGroup = parseNodeGroup(text, 0, stmt, budget);
    for (const n of firstGroup.nodes) upsertNode(n);

    let leftNodes = firstGroup.nodes;
    let cursor = skipWs(text, firstGroup.nextPos);

    while (cursor < text.length) {
      if (++work % 256 === 0) yield;

      const edgeOp = tryParseEdgeOp(text, cursor, stmt, budget);
      if (!edgeOp) {
        throw new MermaidError(
          "E_SYNTAX",
          `Unexpected flowchart syntax near '${text.slice(cursor, cursor + 24)}'`,
          {
            span: {
              offset: stmt.offset + cursor,
              line: stmt.line,
              column: stmt.column + cursor
            }
          }
        );
      }
      const rightGroup = parseNodeGroup(text, edgeOp.nextPos, stmt, budget);
      for (const n of rightGroup.nodes) upsertNode(n);

      for (const src of leftNodes) {
        if (++work % 256 === 0) yield;

        for (const dst of rightGroup.nodes) {
          if (++work % 256 === 0) yield;

          budget.chargeEdges(1);
          edges.push({
            id: `edge_${edges.length + 1}`,
            from: src.id,
            to: dst.id,
            label: edgeOp.label,
            lineStyle: edgeOp.lineStyle,
            startMarker: edgeOp.startMarker,
            endMarker: edgeOp.endMarker,
            span
          });
        }
      }

      leftNodes = rightGroup.nodes;
      cursor = skipWs(text, rightGroup.nextPos);
    }
  }

  if (groupStack.length > 0) {
    throw new MermaidError(
      "E_SYNTAX",
      `Unclosed subgraph '${groupStack[groupStack.length - 1]}' at end of diagram`,
      { span: { offset: headerStmt.offset, line: headerStmt.line, column: headerStmt.column } }
    );
  }

  return {
    family: "flowchart",
    direction,
    title,
    description,
    nodes: Array.from(nodeMap.values(), node => {
      const classes = [...(classAssignments.get(node.id) ?? [])];
      const style = Object.assign({}, classDefinitions.get("default"), ...classes.map(name => classDefinitions.get(name)), nodeStyles.get(node.id));
      return { ...node, classes, style, href: hrefs.get(node.id) };
    }),
    groups,
    edges: edges.map((edge, index) => ({ ...edge, style: { ...edgeStyles.get("default"), ...edgeStyles.get(String(index)) } })),
    notes: []
  };
}

export function parseFlowchart(statements: readonly ScannedStatement[], budget: MermaidBudget): MermaidDocument {
  return drainWork(parseFlowchartSteps(statements, budget));
}
