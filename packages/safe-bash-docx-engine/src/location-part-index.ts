import { documentXmlCache, type DocumentBudget } from "./budget.js";
import { MarkupCompatibility, compatibilityProfileForPart, documentCompatibilityProfile, type CompatibilityContent } from "./compatibility.js";
import { documentDialects, type DocumentDialect } from "./dialect.js";
import type { XmlElement } from "./package-xml.js";
import { collectShapeCarriers, type ShapeCarrier } from "./shape-carriers.js";
import { createPhysicalLocationPath } from "./location-token.js";

export interface PhysicalPath {
  readonly parent?: PhysicalPath;
  readonly index: number;
  readonly length: number;
  order: number;
  end?: number;
  value?: readonly number[];
}

export interface LocationPartIndex {
  readonly paths: ReadonlyMap<XmlElement, PhysicalPath>;
  readonly children: ReadonlyMap<XmlElement, readonly XmlElement[]>;
  readonly branches: ReadonlyMap<XmlElement, XmlElement | undefined>;
  readonly shapeCarriers: ReadonlyMap<XmlElement, ShapeCarrier>;
  readonly shapeBodies: ReadonlyMap<XmlElement, readonly XmlElement[]>;
  readonly bodyRoots: ReadonlySet<XmlElement>;
  readonly bodyWords: ReadonlyMap<XmlElement, string>;
  readonly work: number;
  readonly retainedBytes: number;
}

/** Only immutable parsed roots share physical paths and part-local compatibility. */
export function indexLocationPart(root: XmlElement, partname: string, dialect: DocumentDialect, budget: DocumentBudget): LocationPartIndex {
  const xmlCache = budget[documentXmlCache];
  const cache = xmlCache.immutableRoots?.has(root) ? xmlCache.locationParts ??= new WeakMap() : undefined;
  const key = dialect + ":" + partname;
  const cached = cache?.get(root)?.get(key);
  if (cached) {
    budget.charge("work", cached.work);
    budget.charge("retainedBytes", cached.retainedBytes);
    return cached;
  }
  const before = budget.usage;
  budget.charge("work", key.length);
  budget.charge("retainedBytes", key.length * 2 + 256);
  const { w } = documentDialects[dialect];
  let physicalOrder = 0;
  const paths = new Map<XmlElement, PhysicalPath>();
  const children = new Map<XmlElement, readonly XmlElement[]>();
  const branches = new Map<XmlElement, XmlElement | undefined>();
  const shapeCarriers = new Map<XmlElement, ShapeCarrier>();
  const shapeBodies = new Map<XmlElement, readonly XmlElement[]>();
  const bodyRoots = new Set<XmlElement>();
  const bodyWords = new Map<XmlElement, string>();
  const raw: { node: XmlElement; path: PhysicalPath }[] = [{ node: root, path: { index: 0, length: 0, order: 0 } }];
  let previous: PhysicalPath | undefined;
  while (raw.length) {
    const { node, path } = raw.pop()!;
    // Preorder closes the previous leaf and completed ancestors before
    // the next sibling. Existing parent paths replace closing frames.
    while (previous && previous.length >= path.length) {
      budget.charge("work", 1);
      previous.end = physicalOrder;
      previous = previous.parent;
    }
    budget.charge("work", 1);
    path.order = physicalOrder++;
    paths.set(node, path);
    budget.charge("retainedBytes", 16);
    previous = path;
    for (let i = node.children.length - 1; i >= 0; i--) {
      budget.charge("work", 1);
      // Physical paths share their parent; arrays are reserved only for
      // actual public locations by #add, not for every carrier edge.
      budget.charge("retainedBytes", 96);
      raw.push({ node: node.children[i]!, path: { parent: path, index: i, length: path.length + 1, order: 0 } });
    }
  }
  while (previous) {
    budget.charge("work", 1);
    previous.end = physicalOrder;
    previous = previous.parent;
  }
  const effective = (content: readonly CompatibilityContent[]): void => {
    const pending = [{ content, index: 0, owner: undefined as XmlElement | undefined, nodes: [] as XmlElement[] }];
    while (pending.length) {
      const frame = pending.at(-1)!;
      if (frame.index >= frame.content.length) {
        pending.pop();
        if (frame.owner) {
          children.set(frame.owner, frame.nodes);
          pending.at(-1)?.nodes.push(frame.owner);
        }
        continue;
      }
      const child = frame.content[frame.index++]!;
      budget.charge("work", 1);
      if (!("source" in child) || child.disposition !== "understood") continue;
      pending.push({ content: child.content, index: 0, owner: child.source, nodes: [] });
    }
  };
  const compatibility = new MarkupCompatibility(root, compatibilityProfileForPart(partname), budget);
  for (const branch of compatibility.branches) branches.set(branch.alternateContent, branch.selected);
  effective(compatibility.content);
  const census = collectShapeCarriers(root, dialect, budget, branches);
  for (const body of census.bodyRoots) { budget.charge("retainedBytes", 32); bodyRoots.add(body); }
  for (const carrier of census.carriers) {
    budget.charge("retainedBytes", 96 + carrier.bodies.length * 32);
    budget.charge("work", 1 + carrier.bodies.length);
    shapeCarriers.set(carrier.node, carrier);
    shapeBodies.set(carrier.node, carrier.bodies.map(body => body.node));
    for (const body of carrier.bodies) bodyWords.set(body.node, body.wordNamespace);
  }
  const nativeCarriers = new Map<XmlElement, XmlElement[]>();
  // Native image carriers remain inert read locations; namespace recognition
  // here never changes compatibility branch selection or text understanding.
  const carriers: { node: XmlElement; owner: XmlElement | undefined }[] = [{ node: root, owner: undefined }];
  while (carriers.length) {
    const { node, owner } = carriers.pop()!;
    budget.charge("work", 1);
    if (node.namespace === "http://schemas.openxmlformats.org/markup-compatibility/2006" && node.localName === "AlternateContent") {
      const selected = branches.get(node);
      if (selected) { budget.charge("retainedBytes", 32); carriers.push({ node: selected, owner }); }
      continue;
    }
    if (node.namespace === "urn:schemas-microsoft-com:vml" && node.localName === "imagedata" && owner) {
      const pending = nativeCarriers.get(owner) ?? [];
      if (!nativeCarriers.has(owner)) nativeCarriers.set(owner, pending);
      budget.charge("retainedBytes", 16);
      pending.push(node);
      children.set(node, []);
      continue;
    }
    if (shapeCarriers.has(node) && !children.has(node)) {
      children.set(node, []);
      if (owner) children.set(owner, [...children.get(owner) ?? [], node]);
    }
    if (bodyWords.has(node) && !children.has(node) && owner) {
      effective(new MarkupCompatibility(node, documentCompatibilityProfile, budget).content);
      children.set(owner, [...children.get(owner) ?? [], node]);
    }
    if (!bodyRoots.has(node) && node.namespace === w && node.localName === "txbxContent" && !children.has(node) && owner) {
      effective(new MarkupCompatibility(node, documentCompatibilityProfile, budget).content);
      children.set(owner, [...children.get(owner) ?? [], node]);
    }
    const next = children.has(node) ? node : owner;
    for (let i = node.children.length - 1; i >= 0; i--) {
      budget.charge("retainedBytes", 32);
      carriers.push({ node: node.children[i]!, owner: next });
    }
  }
  for (const [owner, pending] of nativeCarriers) {
    const initial = children.get(owner) ?? [];
    budget.charge("work", initial.length + pending.length);
    budget.charge("retainedBytes", (initial.length + pending.length) * 32);
    const merged = [...new Set([...initial, ...pending])];
    merged.sort((a, b) => {
      const left = paths.get(a)!, right = paths.get(b)!;
      budget.charge("work", Math.min(left.length, right.length) + 1);
      return left.order - right.order;
    });
    children.set(owner, merged);
  }
  for (const nodes of children.values()) Object.freeze(nodes);
  for (const nodes of shapeBodies.values()) Object.freeze(nodes);
  for (const carrier of shapeCarriers.values()) {
    for (const body of carrier.bodies) Object.freeze(body);
    Object.freeze(carrier.bodies);
    Object.freeze(carrier.refusalReasons);
    Object.freeze(carrier);
  }
  const usage = budget.usage;
  const result = { paths, children, branches, shapeCarriers, shapeBodies, bodyRoots, bodyWords,
    work: usage.work - before.work, retainedBytes: usage.retainedBytes - before.retainedBytes };
  if (cache) {
    const parts = cache.get(root) ?? new Map();
    parts.set(key, result);
    cache.set(root, parts);
  }
  return result;
}

export function materializedPath(path: PhysicalPath): readonly number[] {
  if (path.value) return path.value;
  let current = path;
  return path.value = createPhysicalLocationPath(path.length, () => {
    const value = current.index;
    current = current.parent!;
    return value;
  });
}

