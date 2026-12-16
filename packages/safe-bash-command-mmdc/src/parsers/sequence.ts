import { drainWork } from "../work.js";
import { interactionHref } from "../styles.js";
import { parseCssColor } from "../theme.js";
import { checkSafeLabelText } from "../scanner.js";
import {
  MermaidError,
  type DocumentEdge,
  type DocumentGroup,
  type DocumentNode,
  type DocumentNote,
  type EdgeLineStyle,
  type EdgeMarkerKind,
  type MermaidBudget,
  type MermaidDocument,
  type MermaidSourceSpan,
  type SequenceActivationEvent
} from "../contracts.js";
import {
  indexOfChar,
  readWord,
  skipSpaces,
  stripQuotes,
  trimWhitespace
} from "../parser-utils.js";
import type { ScannedStatement } from "../scanner.js";

const encoder = new TextEncoder();

interface OpenSequenceBlock {
  readonly id: string;
  readonly keyword: NonNullable<DocumentGroup["blockKeyword"]>;
  readonly fill?: string | undefined;
  readonly label: string;
  readonly parentId?: string | undefined;
  readonly branches: { label: string; messageIndices: number[] }[];
  readonly span: MermaidSourceSpan;
}

interface ParsedArrowToken {
  readonly arrowEnd: number;
  readonly lineStyle: EdgeLineStyle;
  readonly endMarker: EdgeMarkerKind;
  readonly activateTarget: boolean;
  readonly deactivateSource: boolean;
}

function findSequenceArrow(text: string): {
  readonly fromRaw: string;
  readonly toRaw: string;
  readonly messageText: string;
  readonly arrow: ParsedArrowToken;
} | null {
  // Scan character by character outside quotes for sequence arrow operators:
  // -->>, ->>, -->, ->, --x, -x
  // A single -x can also be part of a participant ID. Keep it as a
  // fallback until a later, unambiguous arrow resolves that boundary.
  let crossCandidate: ReturnType<typeof findSequenceArrow> = null;
  let quote: string | null = null;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i]!;
    if (quote !== null) {
      if (ch === quote && text[i - 1] !== "\\") quote = null;
      continue;
    }
    if (ch === '"' || ch === "'") {
      quote = ch;
      continue;
    }
    if (ch === ":") break;
    if (ch !== "-") continue;

    let arrowLen = 0;
    let lineStyle: EdgeLineStyle = "solid";
    let endMarker: EdgeMarkerKind = "arrow";

    if (text.startsWith("-->>", i)) {
      arrowLen = 4;
      lineStyle = "dotted";
      endMarker = "arrow";
    } else if (text.startsWith("->>", i)) {
      arrowLen = 3;
      lineStyle = "solid";
      endMarker = "arrow";
    } else if (text.startsWith("-->", i)) {
      arrowLen = 3;
      lineStyle = "dotted";
      endMarker = "openArrow";
    } else if (text.startsWith("->", i)) {
      arrowLen = 2;
      lineStyle = "solid";
      endMarker = "openArrow";
    } else if (text.startsWith("--x", i) || text.startsWith("--X", i)) {
      arrowLen = 3;
      lineStyle = "dotted";
      endMarker = "cross";
    } else if (text.startsWith("-x", i) || text.startsWith("-X", i)) {
      arrowLen = 2;
      lineStyle = "solid";
      endMarker = "cross";
    }

    if (arrowLen === 0) continue;

    let cursor = i + arrowLen;
    let activateTarget = false;
    let deactivateSource = false;
    if (text[cursor] === "+") {
      activateTarget = true;
      cursor++;
    } else if (text[cursor] === "-") {
      deactivateSource = true;
      cursor++;
    }

    const fromRaw = trimWhitespace(text.slice(0, i));
    if (!fromRaw) continue;

    const rest = text.slice(cursor);
    const colonIdx = indexOfChar(rest, ":");
    const toRaw = trimWhitespace(colonIdx >= 0 ? rest.slice(0, colonIdx) : rest);
    if (!toRaw) continue;
    const messageText = colonIdx >= 0 ? trimWhitespace(rest.slice(colonIdx + 1)) : "";

    const candidate = {
      fromRaw,
      toRaw,
      messageText,
      arrow: {
        arrowEnd: cursor,
        lineStyle,
        endMarker,
        activateTarget,
        deactivateSource
      }
    };
    if (endMarker === "cross" && arrowLen === 2) {
      crossCandidate ??= candidate;
      continue;
    }
    return candidate;
  }
  return crossCandidate;
}

export function* parseSequenceDiagramSteps(
  statements: readonly ScannedStatement[],
  budget: MermaidBudget
): Generator<void, MermaidDocument, void> {
  yield;

  let work = 0;

  const nodes = new Map<string, DocumentNode>();
  const groups: DocumentGroup[] = [];
  const hrefs = new Map<string, string>();
  const namedLinks = new Map<string, { label: string; href: string }[]>();
  const edges: DocumentEdge[] = [];
  const notes: DocumentNote[] = [];
  const activations: SequenceActivationEvent[] = [];
  const blockStack: OpenSequenceBlock[] = [];

  let sequenceIndex = 0;
  let messageNumber: number | undefined;
  let numberIncrement = 1;
  let pendingCreate: string | undefined;
  let pendingDestroy: string | undefined;
  let openBox: DocumentGroup | undefined;

  const ensureParticipant = (
    rawId: string,
    explicitLabel?: string,
    isActor = false,
    span?: MermaidSourceSpan
  ): string => {
    const id = stripQuotes(trimWhitespace(rawId));
    if (!id) {
      throw new MermaidError("E_SYNTAX", "Missing participant identifier in sequenceDiagram", {
        span
      });
    }
    if (nodes.get(id)?.sequenceDestroyedAt !== undefined) {
      throw new MermaidError("E_SYNTAX", `Participant '${id}' has already been destroyed`, { span });
    }
    const label = explicitLabel !== undefined ? stripQuotes(trimWhitespace(explicitLabel)) : id;
    budget.checkLabelBytes(encoder.encode(label).byteLength, span);

    const existing = nodes.get(id);
    if (!existing) {
      budget.chargeNodes(1);
      nodes.set(id, {
        id,
        label,
        shape: "participant",
        groupId: openBox?.id,
        stereotype: isActor ? "actor" : undefined,
        span
      });
    } else if (explicitLabel !== undefined || isActor) {
      nodes.set(id, {
        ...existing,
        label: explicitLabel !== undefined ? label : existing.label,
        stereotype: isActor ? "actor" : existing.stereotype
      });
    }
    return id;
  };

  const recordStepInBlocks = (stepIdx: number): void => {
    for (const block of blockStack) {
      const currentBranch = block.branches[block.branches.length - 1]!;
      currentBranch.messageIndices.push(stepIdx);
    }
  };

  for (let sIdx = 1; sIdx < statements.length; sIdx++) {
    if (++work % 256 === 0) yield;

    const stmt = statements[sIdx]!;
    const text = stmt.text;
    const span: MermaidSourceSpan = {
      offset: stmt.offset,
      line: stmt.line,
      column: stmt.column,
      length: text.length
    };
    const keyword = readWord(text, 0);
    let afterKw = keyword.next;
    let lowerKw = keyword.word.toLowerCase();

    if (lowerKw === "link" || lowerKw === "links" || lowerKw === "click") {
      checkSafeLabelText(text, budget, span);
      const rest = text.slice(afterKw).trim();
      if (lowerKw === "click") {
        const target = readWord(rest, 0), href = interactionHref(rest.slice(target.next));
        if (href !== undefined) hrefs.set(target.word, href);
      } else {
        const colon = rest.indexOf(":");
        if (colon < 0) throw new MermaidError("E_SYNTAX", "Expected a sequence link target", { span });
        const id = rest.slice(0, colon).trim(), value = rest.slice(colon + 1).trim();
        let entries: [string, unknown][];
        if (lowerKw === "link") {
          const at = value.indexOf("@");
          if (at < 0) throw new MermaidError("E_SYNTAX", "Expected a sequence link label and URL", { span });
          entries = [[value.slice(0, at).trim(), value.slice(at + 1).trim()]];
        } else {
          let links: unknown;
          try { links = JSON.parse(value); }
          catch { throw new MermaidError("E_SYNTAX", "Invalid sequence links mapping", { span }); }
          if (!links || typeof links !== "object" || Array.isArray(links)) throw new MermaidError("E_SYNTAX", "Invalid sequence links mapping", { span });
          entries = Object.entries(links);
        }
        const links = namedLinks.get(id) ?? [];
        for (const [label, url] of entries) {
          if (typeof url !== "string" || !url) throw new MermaidError("E_SYNTAX", "Sequence link URLs must be nonempty strings", { span });
          links.push({ label: checkSafeLabelText(label, budget, span), href: interactionHref(JSON.stringify(url))! });
        }
        namedLinks.set(id, links);
      }
      continue;
    }

    if (lowerKw === "box") {
      if (openBox) throw new MermaidError("E_SYNTAX", "Participant boxes cannot be nested", { span });
      let label = trimWhitespace(text.slice(afterKw)), fill: string | undefined;
      const first = readWord(label, 0);
      let colorEnd = first.next;
      const opening = label.indexOf("(");
      if (opening >= 0 && opening < colorEnd) {
        let depth = 0;
        for (let index = opening; index < label.length; index++) {
          if (label[index] === "(") depth++;
          if (label[index] === ")" && --depth === 0) { colorEnd = index + 1; break; }
        }
      }
      const color = label.slice(0, colorEnd);
      try { parseCssColor(color); fill = color; label = trimWhitespace(label.slice(colorEnd)); } catch { /* A color is optional. */ }
      checkSafeLabelText(label, budget, span);
      openBox = { id: `participant_box_${groups.length}`, label: stripQuotes(label), kind: "participantBox", fill, span };
      budget.enterDepth(1);
      continue;
    }
    if (lowerKw === "autonumber") {
      const start = readWord(text, skipSpaces(text, afterKw));
      const increment = readWord(text, skipSpaces(text, start.next));
      const validNumber = (value: string): boolean => value.length > 0
        && [...value].every(char => char >= "0" && char <= "9")
        && Number.isSafeInteger(Number(value));
      if (start.word && !validNumber(start.word)
        || increment.word && (!validNumber(increment.word) || Number(increment.word) === 0)
        || trimWhitespace(text.slice(increment.next))) {
        throw new MermaidError("E_SYNTAX", "Expected autonumber [start [positive increment]]", { span });
      }
      messageNumber = start.word ? Number(start.word) : 1;
      numberIncrement = increment.word ? Number(increment.word) : 1;
      continue;
    }

    const creating = lowerKw === "create";
    if (creating) {
      if (pendingCreate) throw new MermaidError("E_SYNTAX", "Creation requires a message to the new participant", { span });
      const declaration = readWord(text, skipSpaces(text, afterKw));
      lowerKw = declaration.word.toLowerCase();
      afterKw = declaration.next;
      if (lowerKw !== "participant" && lowerKw !== "actor") {
        throw new MermaidError("E_SYNTAX", "Expected create participant or create actor", { span });
      }
    }
    if (lowerKw === "destroy") {
      const id = stripQuotes(trimWhitespace(text.slice(afterKw)));
      if (pendingDestroy || !nodes.has(id) || nodes.get(id)?.sequenceDestroyedAt !== undefined) {
        throw new MermaidError("E_SYNTAX", "Destruction requires a live participant and its next message", { span });
      }
      pendingDestroy = id;
      continue;
    }

    if (lowerKw === "participant" || lowerKw === "actor") {
      const rest = trimWhitespace(text.slice(afterKw));
      // Check for " as " keyword outside quotes
      let asIndex = -1;
      let q: string | null = null;
      for (let i = 0; i <= rest.length - 4; i++) {
        if (++work % 256 === 0) yield;

        const c = rest[i]!;
        if (q !== null) {
          if (c === q && rest[i - 1] !== "\\") q = null;
          continue;
        }
        if (c === '"' || c === "'") {
          q = c;
          continue;
        }
        if (
          (c === " " || c === "\t") &&
          rest.slice(i + 1, i + 3).toLowerCase() === "as" &&
          (rest[i + 3] === " " || rest[i + 3] === "\t")
        ) {
          asIndex = i;
          break;
        }
      }

      const idPart = asIndex >= 0 ? trimWhitespace(rest.slice(0, asIndex)) : rest;
      const labelPart = asIndex >= 0 ? trimWhitespace(rest.slice(asIndex + 4)) : undefined;
      if (creating && nodes.has(stripQuotes(idPart))) {
        throw new MermaidError("E_SYNTAX", `Participant '${idPart}' already exists`, { span });
      }
      const id = ensureParticipant(idPart, labelPart, lowerKw === "actor", span);
      if (creating) pendingCreate = id;
      continue;
    }

    if (lowerKw === "activate" || lowerKw === "deactivate") {
      const targetRaw = trimWhitespace(text.slice(afterKw));
      const participantId = ensureParticipant(targetRaw, undefined, false, span);
      activations.push({
        participantId,
        action: lowerKw as "activate" | "deactivate",
        sequenceIndex: Math.max(0, sequenceIndex - 1),
        span
      });
      continue;
    }

    if (lowerKw === "note") {
      const rest = trimWhitespace(text.slice(afterKw));
      const colonIdx = indexOfChar(rest, ":");
      if (colonIdx < 0) {
        throw new MermaidError("E_SYNTAX", "Sequence 'Note' requires ': <text>'", { span });
      }
      const headerPart = trimWhitespace(rest.slice(0, colonIdx));
      const noteText = stripQuotes(trimWhitespace(rest.slice(colonIdx + 1)));
      budget.checkLabelBytes(encoder.encode(noteText).byteLength, span);

      const lowerHeader = headerPart.toLowerCase();
      let position: "left" | "right" | "over";
      let targetsRaw: string;

      if (lowerHeader.startsWith("left of ")) {
        position = "left";
        targetsRaw = trimWhitespace(headerPart.slice("left of ".length));
      } else if (lowerHeader.startsWith("right of ")) {
        position = "right";
        targetsRaw = trimWhitespace(headerPart.slice("right of ".length));
      } else if (lowerHeader.startsWith("over ")) {
        position = "over";
        targetsRaw = trimWhitespace(headerPart.slice("over ".length));
      } else {
        throw new MermaidError(
          "E_SYNTAX",
          `Invalid sequence Note placement '${headerPart}' (expected 'left of', 'right of', or 'over')`,
          { span }
        );
      }

      const targetIds = targetsRaw
        .split(",")
        .map((t) => ensureParticipant(t, undefined, false, span));

      const stepIdx = sequenceIndex++;
      recordStepInBlocks(stepIdx);
      notes.push({
        id: `note_${notes.length + 1}`,
        text: noteText,
        targetIds,
        position,
        sequenceIndex: stepIdx,
        span
      });
      continue;
    }

    if (lowerKw === "loop" || lowerKw === "alt" || lowerKw === "opt"
      || lowerKw === "par" || lowerKw === "critical" || lowerKw === "break" || lowerKw === "rect") {
      const value = stripQuotes(trimWhitespace(text.slice(afterKw)));
      let fill: string | undefined;
      if (lowerKw === "rect") {
        try { parseCssColor(value); fill = value; }
        catch { throw new MermaidError("E_SYNTAX", "Expected a CSS color after rect", { span }); }
      }
      const label = fill === undefined ? value : "";
      budget.checkLabelBytes(encoder.encode(label).byteLength, span);
      const parentId = blockStack.length > 0 ? blockStack[blockStack.length - 1]!.id : undefined;
      const blockId = `seq_block_${groups.length + blockStack.length + 1}`;
      blockStack.push({
        id: blockId,
        keyword: lowerKw,
        fill,
        label,
        parentId,
        branches: [{ label, messageIndices: [] }],
        span
      });
      budget.enterDepth(blockStack.length);
      continue;
    }

    if (lowerKw === "else" || lowerKw === "and" || lowerKw === "option") {
      const current = blockStack[blockStack.length - 1];
      const expected = lowerKw === "else" ? "alt" : lowerKw === "and" ? "par" : "critical";
      if (!current || current.keyword !== expected) {
        throw new MermaidError("E_SYNTAX", `'${lowerKw}' is only valid inside a '${expected}' sequence block`, { span });
      }
      if (current.branches.at(-1)!.messageIndices.length === 0) recordStepInBlocks(sequenceIndex++);
      const branchLabel = stripQuotes(trimWhitespace(text.slice(afterKw))) || lowerKw;
      budget.checkLabelBytes(encoder.encode(branchLabel).byteLength, span);
      current.branches.push({ label: branchLabel, messageIndices: [] });
      continue;
    }

    if (lowerKw === "end") {
      if (blockStack.at(-1)?.branches.at(-1)?.messageIndices.length === 0) recordStepInBlocks(sequenceIndex++);
      const closed = blockStack.pop();
      if (!closed && openBox) { groups.push(openBox); openBox = undefined; continue; }
      if (!closed) {
        throw new MermaidError("E_SYNTAX", "Unexpected 'end' without matching sequence block", {
          span
        });
      }
      groups.push({
        id: closed.id,
        label: closed.label,
        parentId: closed.parentId,
        kind: "sequenceBlock",
        blockKeyword: closed.keyword,
        fill: closed.fill,
        branches: closed.branches,
        span: closed.span
      });
      continue;
    }

    // Otherwise parse as sequence message
    const msg = findSequenceArrow(text);
    if (!msg) {
      throw new MermaidError("E_SYNTAX", `Unrecognized sequenceDiagram statement: '${text}'`, {
        span
      });
    }

    const fromId = ensureParticipant(msg.fromRaw, undefined, false, span);
    const toId = ensureParticipant(msg.toRaw, undefined, false, span);
    const label = stripQuotes(msg.messageText);
    budget.checkLabelBytes(encoder.encode(label).byteLength, span);
    budget.chargeEdges(1);

    const stepIdx = sequenceIndex++;
    recordStepInBlocks(stepIdx);
    if (pendingCreate) {
      if (toId !== pendingCreate || fromId === toId) {
        throw new MermaidError("E_SYNTAX", "The next message must target the created participant", { span });
      }
      nodes.set(toId, { ...nodes.get(toId)!, sequenceCreatedAt: stepIdx });
      pendingCreate = undefined;
    }
    if (pendingDestroy) {
      if (fromId !== pendingDestroy && toId !== pendingDestroy) {
        throw new MermaidError("E_SYNTAX", "The next message must involve the destroyed participant", { span });
      }
      nodes.set(pendingDestroy, { ...nodes.get(pendingDestroy)!, sequenceDestroyedAt: stepIdx });
      pendingDestroy = undefined;
    }
    if (messageNumber !== undefined && !Number.isSafeInteger(messageNumber)) {
      throw new MermaidError("E_SYNTAX", "Sequence message number exceeds the safe integer range", { span });
    }

    if (msg.arrow.activateTarget) {
      activations.push({
        participantId: toId,
        action: "activate",
        sequenceIndex: stepIdx,
        span
      });
    }
    if (msg.arrow.deactivateSource) {
      activations.push({
        participantId: fromId,
        action: "deactivate",
        sequenceIndex: stepIdx,
        span
      });
    }

    edges.push({
      id: `seq_msg_${edges.length + 1}`,
      from: fromId,
      to: toId,
      label: label || undefined,
      messageNumber,
      lineStyle: msg.arrow.lineStyle,
      startMarker: "none",
      endMarker: msg.arrow.endMarker,
      activateTarget: msg.arrow.activateTarget || undefined,
      deactivateSource: msg.arrow.deactivateSource || undefined,
      sequenceIndex: stepIdx,
      span
    });
    if (messageNumber !== undefined) messageNumber += numberIncrement;
  }

  if (pendingCreate || pendingDestroy) {
    throw new MermaidError("E_SYNTAX", "Participant creation or destruction requires a message");
  }
  if (blockStack.length > 0) {
    const unclosed = blockStack[blockStack.length - 1]!;
    throw new MermaidError(
      "E_SYNTAX",
      `Unclosed sequence block '${unclosed.keyword}'`,
      { span: unclosed.span }
    );
  }

  if (openBox) throw new MermaidError("E_SYNTAX", "Unclosed participant box", { span: openBox.span });
  return {
    family: "sequence",
    direction: "TD",
    nodes: Array.from(nodes.values(), node => ({ ...node, href: hrefs.get(node.id), links: namedLinks.get(node.id) })),
    groups,
    edges,
    notes,
    activations
  };
}

export function parseSequenceDiagram(statements: readonly ScannedStatement[], budget: MermaidBudget): MermaidDocument {
  return drainWork(parseSequenceDiagramSteps(statements, budget));
}
