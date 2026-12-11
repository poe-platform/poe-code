import type { DocumentBudget } from "./budget.js";
import type { Location } from "./location-token.js";
import type { DocumentLocations } from "./locations.js";
import type { DocumentArchiveEditor } from "./package-write.js";
import type { XmlElement } from "./package-xml.js";
import { containsRevision, revisionInfo } from "./revision-markup.js";
import { storedIntegerIdentity } from "./stored-lexical.js";
import { UnsupportedEditError } from "./xml-write.js";

interface MoveRange {
  readonly name: string;
  readonly id: string;
  readonly side: "moveFrom" | "moveTo";
  readonly story: XmlElement;
  readonly members: XmlElement[];
  readonly wrappers: XmlElement[];
}

/** Pair physical range endpoints before any edit; wrappers alone never authorize a move. */
export function validateRevisionMoves(document: DocumentLocations, editor: DocumentArchiveEditor, selected: readonly Location[], budget: DocumentBudget): void {
  const selectedByPart = new Map<string, Set<XmlElement>>();
  for (const location of selected) {
    let node = editor.xml(location.value.part.slice(1)).root;
    budget.charge("work", location.value.path.length + 1);
    for (const index of location.value.path) node = node.children[index]!;
    if (revisionInfo(node)?.type !== "move") continue;
    let nodes = selectedByPart.get(location.value.part);
    if (!nodes) selectedByPart.set(location.value.part, nodes = new Set());
    nodes.add(node);
    budget.charge("retainedBytes", 64);
  }
  if (!selectedByPart.size) return;
  const stories = document.list("story", { scope: "all-stories" });
  for (const [part, selectedNodes] of selectedByPart) {
    const root = editor.xml(part.slice(1)).root;
    const storyRoots = new Set<XmlElement>();
    for (const location of stories) if (location.value.part === part) {
      let node = root;
      budget.charge("work", location.value.path.length + 1);
      for (const index of location.value.path) node = node.children[index]!;
      storyRoots.add(node);
    }
    const pairs = new Map<XmlElement, Map<string, MoveRange[]>>();
    let active: MoveRange | undefined;
    const otherRanges = new Set<string>();
    const pending: { node: XmlElement; parent?: XmlElement; grandparent?: XmlElement; story?: XmlElement }[] = [{ node: root }];
    while (pending.length) {
      const { node, parent, grandparent, story: inheritedStory } = pending.pop()!;
      const story = storyRoots.has(node) ? node : inheritedStory;
      budget.charge("work", 1);
      const info = revisionInfo(node);
      if (active && active.story !== story) throw new UnsupportedEditError("Move endpoints and wrappers must belong to the same story.");
      if (info?.type === "move") {
        if (!story || !parent || parent !== story && (parent.localName !== "p" || parent.namespace !== node.namespace || grandparent !== story))
          throw new UnsupportedEditError("Move decisions require ordinary paragraphs in the same story; table, nested and wrapped owners are unsupported.");
        const side = info.markup.startsWith("moveFrom") ? "moveFrom" : "moveTo";
        const id = storedIntegerIdentity(info.id ?? undefined);
        if (id === undefined) throw new UnsupportedEditError("Move wrappers and endpoints require valid integer IDs.");
        if (info.markup.endsWith("RangeStart") || info.markup.endsWith("RangeEnd")) {
          if (node.children.length || node.content.some(content => content.kind !== "text" || content.text.trim().length))
            throw new UnsupportedEditError("Move range endpoints must be empty.");
          if (info.markup.endsWith("RangeStart")) {
            if (active || otherRanges.size) throw new UnsupportedEditError("Move ranges overlap or nest another review range; decide non-overlapping pairs only.");
            if (!info.name) throw new UnsupportedEditError("Move range starts require a shared nonempty name.");
            active = { name: info.name, id, side, story, members: [node], wrappers: [] };
            let named = pairs.get(story);
            if (!named) pairs.set(story, named = new Map());
            const pair = named.get(info.name) ?? [];
            if (pair.some(range => range.side === side)) throw new UnsupportedEditError("Move range names have duplicate source or destination sides.");
            pair.push(active); named.set(info.name, pair);
            budget.charge("retainedBytes", 256);
          } else {
            if (!active || active.side !== side || active.id !== id) throw new UnsupportedEditError("Move range endpoint IDs or sides do not match; repair the complete pair before deciding it.");
            if (!active.wrappers.length) throw new UnsupportedEditError("Each move range requires an ordinary inline text wrapper.");
            active.members.push(node);
            active = undefined;
          }
        } else {
          if (!active || active.side !== side) throw new UnsupportedEditError("Each move wrapper requires its matching source or destination range.");
          active.members.push(node); active.wrappers.push(node);
          budget.charge("retainedBytes", 16);
          // The decision path checks every run, nested revision, field and opaque child.
          continue;
        }
      } else if (active) {
        if (info) throw new UnsupportedEditError("Move ranges overlap another revision; decide non-overlapping pairs only.");
        if (node.namespace !== active.story.namespace || !["p", "pPr", "bookmarkStart", "bookmarkEnd", "commentRangeStart", "commentRangeEnd", "proofErr"].includes(node.localName))
          throw new UnsupportedEditError("Move ranges support ordinary paragraph text wrappers and unrelated annotation markers only.");
        if (node.localName === "pPr") {
          if (containsRevision(node, budget)) throw new UnsupportedEditError("Move ranges overlap paragraph property revisions.");
          continue;
        }
      } else if (info && (info.markup.endsWith("RangeStart") || info.markup.endsWith("RangeEnd"))) {
        const key = info.namespace + ":" + info.markup.slice(0, info.markup.lastIndexOf("Range")) + ":" + (storedIntegerIdentity(info.id ?? undefined) ?? info.id);
        if (info.markup.endsWith("RangeStart")) otherRanges.add(key); else otherRanges.delete(key);
      }
      budget.charge("retainedBytes", node.children.length * 32);
      for (let index = node.children.length - 1; index >= 0; index--) pending.push({ node: node.children[index]!, parent: node, ...(parent ? { grandparent: parent } : {}), ...(story ? { story } : {}) });
    }
    if (active) throw new UnsupportedEditError("Move range is missing its closing endpoint.");
    for (const named of pairs.values()) for (const pair of named.values()) {
      if (pair.length !== 2) throw new UnsupportedEditError("A move requires a complete source/destination pair with the same name in the same story.");
      const members = pair.flatMap(range => range.members);
      if (!members.some(node => selectedNodes.has(node))) continue;
      if (members.some(node => !selectedNodes.has(node))) throw new UnsupportedEditError("Select the complete move pair, including both wrappers and all four endpoints; use --all in a scope containing both sides.");
      for (const range of pair) for (const wrapper of range.wrappers) for (const run of wrapper.children) {
        budget.charge("work", run.children.length + 1);
        budget.charge("retainedBytes", run.children.reduce((size, child) => size + child.text.length * 2 + 16, 0));
      }
      const texts = pair.map(range => range.wrappers.map(wrapper => wrapper.children.map(run => run.children.map(child =>
        child.localName === "t" || child.localName === "delText" ? child.text : child.localName === "tab" ? "\t" : ["br", "cr"].includes(child.localName) ? "\n" : ""
      ).join("")).join("")).join("\n"));
      budget.charge("retainedBytes", texts.reduce((size, text) => size + text.length * 2, 0));
      if (texts[0] !== texts[1]) throw new UnsupportedEditError("Move source and destination text must match; changed or compound moves require separate support.");
    }
  }
}
