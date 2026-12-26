import { yieldTurn } from "safe-bash-contracts/yield";
import {
  HtmlBudget,
  HtmlCancellationError,
  HtmlError,
  type MutableHtmlNode as HtmlNode,
  type HtmlNode as PublicHtmlNode,
  type HtmlOptions,
  type HtmlNamespace
} from "./contracts.js";
import { HtmlTokenizer, rawElements, voidElements, type HtmlToken } from "./tokenizer.js";
import { StreamingHtmlTokenizer } from "./streaming-tokenizer.js";
import { asciiLower, htmlSpace } from "./entities.js";
import { formatting, blocks, framesetBlockingElements, headElements, tableAllowedElements, headingElements, htmlScopeBarriers, mathmlScopeBarriers, svgScopeBarriers, specialHtmlElements, captionBreakingElements, tableCloseElements, endScopeExtraElements, svgNames, svgAttributes } from "./tree-rules.js";
function allSpace(data: string): boolean {
  for (const c of data) if (!htmlSpace(c)) return false;
  return true;
}
interface Owner {
  source: string | undefined;
  mutated: boolean;
}
const kNode = Symbol("node");
const kOwner = Symbol("owner");
export type FastMutableNode = HtmlNode & { _view?: PublicHtmlNode; _childViews?: readonly PublicHtmlNode[]; _owner?: Owner; _attrsFrozen?: boolean };
type FastPublicView = PublicHtmlNode & { readonly [kNode]?: FastMutableNode; readonly [kOwner]?: Owner };
const owners = {
  get(node: PublicHtmlNode | HtmlNode): Owner | undefined {
    return (node as FastPublicView)[kOwner] ?? (node as FastMutableNode)._owner;
  },
  set(node: PublicHtmlNode | HtmlNode, owner: Owner): void {
    (node as FastMutableNode)._owner = owner;
  }
};
const internals = {
  has(node: PublicHtmlNode): boolean { return Boolean((node as FastPublicView)[kNode]); },
  get(node: PublicHtmlNode): FastMutableNode | undefined { return (node as FastPublicView)[kNode]; }
};
export function getInternalHtmlNode(node: PublicHtmlNode): FastMutableNode | undefined {
  if (!node || typeof node !== "object") throw new HtmlError("E_OWNERSHIP", "Unowned HTML node");
  return internals.get(node);
}
export function getPublicHtmlView(node: FastMutableNode): PublicHtmlNode {
  let view = node._view;
  if (!view) {
    const v = Object.create(publicViewProto) as Record<symbol, unknown>;
    v[kNode] = node;
    v[kOwner] = node._owner;
    Object.freeze(v);
    view = v as unknown as PublicHtmlNode;
    node._view = view;
  }
  return view;
}
const views = {
  get(node: HtmlNode): PublicHtmlNode | undefined { return getPublicHtmlView(node as FastMutableNode); }
};
const childViews = {
  get(node: HtmlNode): readonly PublicHtmlNode[] | undefined { return (node as FastMutableNode)._childViews; },
  set(node: HtmlNode, cv: readonly PublicHtmlNode[]): void { (node as FastMutableNode)._childViews = cv; }
};
const publicViewProto = {};
for (const key of ["kind", "name", "data", "namespace"] as const) {
  Object.defineProperty(publicViewProto, key, {
    enumerable: true,
    get(this: FastPublicView) { return this[kNode]![key]; }
  });
}
Object.defineProperty(publicViewProto, "attributes", {
  enumerable: true,
  get(this: FastPublicView) {
    const n = this[kNode]!;
    if (!n._attrsFrozen) {
      for (const attribute of n.attributes) Object.freeze(attribute);
      Object.freeze(n.attributes);
      n._attrsFrozen = true;
    }
    return n.attributes;
  }
});
Object.defineProperty(publicViewProto, "children", {
  enumerable: true,
  get(this: FastPublicView) {
    const n = this[kNode]!;
    let cv = n._childViews;
    if (!cv) {
      cv = Object.freeze(n.children.map((child) => getPublicHtmlView(child as FastMutableNode)));
      n._childViews = cv;
    }
    return cv;
  }
});
for (const key of ["parent", "previousSibling", "nextSibling", "templateContents"] as const) {
  Object.defineProperty(publicViewProto, key, {
    enumerable: true,
    get(this: FastPublicView) {
      const n = this[kNode]![key] as FastMutableNode | null | undefined;
      return n ? getPublicHtmlView(n) : n;
    }
  });
}
Object.freeze(publicViewProto);
function expose(document: HtmlNode, budget: HtmlBudget): PublicHtmlNode {
  const pending = [{ node: document as FastMutableNode, depth: 0 }];
  const docOwner = owners.get(document)!;
  while (pending.length) {
    const { node, depth } = pending.pop()!;
    budget.bound("depth", depth);
    budget.charge("work", 1);
    budget.charge("retainedBytes", 128 + node.children.length * 8);
    node._owner = docOwner;
    for (const child of node.children) pending.push({ node: child as FastMutableNode, depth: depth + 1 });
    if (node.templateContents) pending.push({ node: node.templateContents as FastMutableNode, depth: depth + 1 });
  }
  return getPublicHtmlView(document as FastMutableNode);
}
export function ownsHtmlNode(node: PublicHtmlNode): boolean {
  return internals.has(node);
}
export function originalSource(node: PublicHtmlNode): string {
  const owner = owners.get(node);
  if (!owner) throw new HtmlError("E_OWNERSHIP", "Node is not owned by this HTML engine");
  if (node.kind !== "document")
    throw new HtmlError(
      "E_UNSUPPORTED",
      "Original serialization is defined only for a complete document"
    );
  if (owner.mutated)
    throw new HtmlError("E_MUTATED", "Original source does not represent the mutated tree");
  if (owner.source === undefined) throw new HtmlError("E_UNSUPPORTED", "Original source was not retained");
  return owner.source;
}
function unlink(node: HtmlNode): void {
  const parent = node.parent;
  if (!parent) return;
  const index = parent.children.indexOf(node);
  if (index < 0) throw new HtmlError("E_OWNERSHIP", "Inconsistent parent link");
  if (node.previousSibling) node.previousSibling.nextSibling = node.nextSibling;
  if (node.nextSibling) node.nextSibling.previousSibling = node.previousSibling;
  parent.children.splice(index, 1);
  node.parent = null;
  node.previousSibling = null;
  node.nextSibling = null;
}
export function detachHtmlNode(node: PublicHtmlNode, options: HtmlOptions): void {
  const budget = new HtmlBudget(options);
  const owner = owners.get(node);
  if (!owner) throw new HtmlError("E_OWNERSHIP", "Unowned node");
  const internal = internals.get(node);
  if (!internal) throw new HtmlError("E_OWNERSHIP", "Unowned node");
  const parent = internal.parent;
  budget.charge("work", parent?.children.length ?? 1);
  budget.charge("retainedBytes", (parent?.children.length ?? 0) * 8);
  unlink(internal);
  if (parent)
    childViews.set(parent, Object.freeze(parent.children.map((child) => views.get(child)!)));
  owner.mutated = true;
}
/** Replace an existing attribute through engine ownership; preserve insertion order. */
export function replaceHtmlAttribute(node: PublicHtmlNode, name: string, value: string, options: HtmlOptions): void {
  const budget = new HtmlBudget(options);
  const internal = internals.get(node), owner = owners.get(node);
  if (!internal || !owner) throw new HtmlError("E_OWNERSHIP", "Unowned node");
  budget.charge("work", internal.attributes.length + value.length);
  budget.charge("retainedBytes", internal.attributes.length * 64 + value.length * 2);
  if (!internal.attributes.some(a => a.namespace === "none" && a.name === name)) return;
  internal.attributes = Object.freeze(internal.attributes.map(a => a.namespace === "none" && a.name === name ? Object.freeze({ ...a, value }) : a)) as unknown as HtmlNode["attributes"];
  owner.mutated = true;
}
function attach(parent: HtmlNode, node: HtmlNode, before?: HtmlNode): void {
  unlink(node);
  const index = before ? parent.children.indexOf(before) : parent.children.length;
  if (index < 0) throw new HtmlError("E_OWNERSHIP", "Insertion reference has another parent");
  const previous = parent.children[index - 1] ?? null;
  const next = parent.children[index] ?? null;
  node.parent = parent;
  node.previousSibling = previous;
  node.nextSibling = next;
  if (previous) previous.nextSibling = node;
  if (next) next.previousSibling = node;
  parent.children.splice(index, 0, node);
}
/** Original-source retention is optional for projections and normalized output. */
export async function parseHtml(
  source: AsyncIterable<Uint8Array>,
  options: HtmlOptions,
  originalSource: "retain" | "discard" = "retain"
): Promise<PublicHtmlNode> {
  const budget = new HtmlBudget(options);
  const owner: Owner = { source: originalSource === "retain" ? "" : undefined, mutated: false };
  async function* normalized(): AsyncGenerator<string> {
    let first = true, carriage = false;
    for await (const original of decodedHtml(source, options)) {
      if (owner.source !== undefined) {
        budget.charge("retainedBytes", original.length * 2);
        owner.source += original;
      }
      let text = "";
      for (const character of original) {
        budget.charge("work", 1);
        if (first) { first = false; if (character === "\ufeff") continue; }
        if (carriage && character === "\n") { carriage = false; continue; }
        carriage = character === "\r";
        text += carriage ? "\n" : character;
      }
      yield text;
    }
  }
  const tokenizer = new StreamingHtmlTokenizer(normalized(), budget);
  const tree = buildTree(owner, budget);
  let step = tree.next();
  let failure: { error: unknown } | undefined;
  try {
    while (!step.done) step = tree.next(await tokenizer.next(step.value.raw, step.value.foreign));
  } catch (error) { failure = { error }; }
  try { await tokenizer.close(); }
  catch (error) {
    if (failure) throw new AggregateError([failure.error, error], "HTML input and cleanup failed");
    throw error;
  }
  if (failure) throw failure.error;
  return step.value as PublicHtmlNode;
}

export async function* decodedHtml(source: AsyncIterable<Uint8Array>, options: HtmlOptions): AsyncGenerator<string> {
  const budget = new HtmlBudget(options);
  const decoder = new TextDecoder("utf-8", { fatal: false, ignoreBOM: true });
  const iterator = source[Symbol.asyncIterator]();
  let complete = false, sinceYield = 0;
  let failed = false;
  let failure: unknown;
  const closeInput = async (): Promise<void> => {
    if (!complete && iterator.return) {
      try { await iterator.return(); }
      catch (cleanup) {
        if (failed) throw new AggregateError([failure, cleanup], "HTML input and cleanup failed");
        throw cleanup;
      }
    }
  };
  const abort = (): never => {
    throw new HtmlCancellationError(options.signal);
  };
  try {
    while (true) {
      budget.charge("work", 1);
      if (++sinceYield >= 4096) { await yieldTurn(); budget.check(); sinceYield = 0; }
      let listener: () => void = () => {};
      const cancellation = new Promise<never>((_, reject) => {
        listener = () => reject(new HtmlCancellationError(options.signal));
        options.signal.addEventListener("abort", listener, { once: true });
      });
      let result: IteratorResult<Uint8Array>;
      try {
        result = await Promise.race([iterator.next(), cancellation]);
      } finally {
        options.signal.removeEventListener("abort", listener);
      }
      if (options.signal.aborted) abort();
      if (result.done) {
        complete = true;
        break;
      }
      const chunk = result.value;
      budget.check();
      const typedArrayPrototype = Object.getPrototypeOf(Uint8Array.prototype);
      if (
        !ArrayBuffer.isView(chunk) ||
        Object.getOwnPropertyDescriptor(typedArrayPrototype, Symbol.toStringTag)!.get!.call(chunk) !== "Uint8Array"
      )
        throw new HtmlError("E_UNSUPPORTED", "HTML input requires byte chunks");
      const byteLength = Object.getOwnPropertyDescriptor(typedArrayPrototype, "byteLength")!
        .get!.call(chunk) as number;
      budget.charge("inputBytes", byteLength);
      budget.charge("retainedBytes", byteLength * 2);
      budget.charge("work", byteLength);
      for (let offset = 0; offset < byteLength; offset += 4096) {
        if (sinceYield >= 4096) { await yieldTurn(); budget.check(); sinceYield = 0; }
        sinceYield += Math.min(4096, byteLength - offset);
        const text = decoder.decode(Uint8Array.prototype.subarray.call(chunk, offset, Math.min(byteLength, offset + 4096)), { stream: true });
        budget.charge("decodedBytes", text.length * 2);
        yield text;
      }
    }
  } catch (error) {
    failed = true;
    failure = error;
  } finally { await closeInput(); }
  if (failed) throw failure;
  const tail = decoder.decode();
  budget.charge("decodedBytes", tail.length * 2);
  budget.charge("retainedBytes", tail.length * 2);
  yield tail;
}
export function parseHtmlSync(
  original: string,
  options: HtmlOptions,
  existingBudget?: HtmlBudget
): PublicHtmlNode {
  const budget = existingBudget ?? new HtmlBudget(options);
  budget.charge("retainedBytes", original.length * 2);
  let normalized = "";
  if (original.charCodeAt(0) !== 0xfeff && !original.includes("\r")) {
    budget.charge("work", original.length);
    normalized = original;
  } else {
    for (let i = 0; i < original.length; i++) {
      budget.charge("work", 1);
      if (i === 0 && original[i] === "\uFEFF") continue;
      if (original[i] === "\r") {
        normalized += "\n";
        if (original[i + 1] === "\n") i++;
      } else normalized += original[i];
    }
  }

  const tree = buildTree({ source: original, mutated: false }, budget);
  const tokenizer = new HtmlTokenizer(normalized, budget);
  let step = tree.next();
  while (!step.done) step = tree.next(tokenizer.next(step.value.raw, step.value.foreign));
  return step.value;
}

function* buildTree(owner: Owner, budget: HtmlBudget): Generator<{ raw: string | undefined; foreign: boolean }, PublicHtmlNode, HtmlToken | undefined> {
  const make = (
    kind: HtmlNode["kind"],
    name = "",
    data = "",
    namespace: HtmlNamespace = "html"
  ): HtmlNode => {
    budget.charge("nodes", 1);
    budget.charge("retainedBytes", 128 + (name.length + data.length) * 2);
    const node: HtmlNode = {
      kind,
      name,
      data,
      namespace,
      attributes: [],
      children: [],
      parent: null,
      previousSibling: null,
      nextSibling: null
    };
    owners.set(node, owner);
    return node;
  };
  const append = (parent: HtmlNode, node: HtmlNode, before?: HtmlNode): void => {
    budget.charge(
      "work",
      (node.parent?.children.length ?? 0) + (before ? parent.children.length : 1)
    );
    attach(parent, node, before);
  };
  const document = make("document");
  const html = make("element", "html");
  const head = make("element", "head");
  let body: HtmlNode | undefined;
  append(document, html);
  append(html, head);
  const stack: HtmlNode[] = [html];
  const active: (HtmlNode | null)[] = [];
  let form: HtmlNode | null = null;
  let initial = true, quirks = true, framesetOk = true;
  let mode: "beforeHead" | "head" | "afterHead" | "body" | "afterBody" | "afterHtml" | "frameset" | "afterFrameset" | "afterFramesetHtml" = "beforeHead";
  const current = (): HtmlNode => stack[stack.length - 1]!;
  const target = (node = current()): HtmlNode => node.templateContents ?? node;
  const push = (node: HtmlNode): void => {
    budget.bound("depth", stack.length + 1);
    stack.push(node);
  };
  const enterBody = (): void => {
    mode = "body";
    stack.length = 1;
    if (!body) {
      body = make("element", "body");
      append(html, body);
    }
    push(body);
  };
  const find = (name: string): number => {
    for (let i = stack.length - 1; i >= 0; i--) {
      budget.charge("work", 1);
      if (stack[i]!.name.toLowerCase() === name) return i;
    }
    return -1;
  };
  const pop = (name: string): void => {
    const i = find(name);
    if (i > 0) stack.length = i;
  };
  const inScope = (names: readonly string[], extra: readonly string[] = []): number => {
    for (let i = stack.length - 1; i >= 0; i--) {
      budget.charge("work", 1);
      const node = stack[i]!;
      if (node.namespace === "html" && names.includes(node.name)) return i;
      if (
        (node.namespace === "html" &&
          (htmlScopeBarriers.has(node.name) ||
            extra.includes(node.name))) ||
        (node.namespace === "mathml" && mathmlScopeBarriers.has(node.name)) ||
        (node.namespace === "svg" && svgScopeBarriers.has(node.name))
      )
        return -1;
    }
    return -1;
  };
  const headings = ["h1", "h2", "h3", "h4", "h5", "h6"];
  const clearFormatting = (): void => {
    while (active.length) {
      budget.charge("work", 1);
      if (active.pop() === null) break;
    }
  };
  const closeCell = (): void => {
    const index = inScope(["td", "th"]);
    if (index > 0) {
      stack.length = index;
      clearFormatting();
    }
  };
  const mergeAttributes = (node: HtmlNode, attributes: HtmlNode["attributes"]): void => {
    const names = new Set(node.attributes.map((attribute) => attribute.name));
    budget.charge("work", node.attributes.length + attributes.length);
    for (const attribute of attributes) {
      if (names.has(attribute.name)) continue;
      budget.charge("retainedBytes", 64 + (attribute.name.length + attribute.value.length) * 2);
      node.attributes.push(attribute);
      names.add(attribute.name);
    }
  };
  const clone = (node: HtmlNode): HtmlNode => {
    const n = make("element", node.name, "", node.namespace);
    budget.charge("attributes", node.attributes.length);
    budget.charge(
      "retainedBytes",
      node.attributes.reduce((sum, a) => sum + 64 + (a.name.length + a.value.length) * 2, 0)
    );
    n.attributes = node.attributes.map((a) => ({ ...a }));
    return n;
  };
  const addFormatting = (node: HtmlNode): void => {
    let equivalent = 0;
    entries: for (let i = active.length - 1; i >= 0; i--) {
      budget.charge("work", 1);
      const previous = active[i];
      if (!previous) break;
      if (previous.namespace !== node.namespace || previous.name !== node.name ||
        previous.attributes.length !== node.attributes.length) continue;
      for (const attribute of node.attributes) {
        let matched = false;
        for (const other of previous.attributes) {
          budget.charge("work", 1 + attribute.name.length + other.name.length);
          if (attribute.namespace !== other.namespace || attribute.name !== other.name) continue;
          budget.charge("work", attribute.value.length + other.value.length);
          if (attribute.value !== other.value) continue entries;
          matched = true;
          break;
        }
        if (!matched) continue entries;
      }
      if (++equivalent === 3) {
        // Drop only the oldest active entry; its original DOM node stays intact.
        budget.charge("work", active.length - i);
        active.splice(i, 1);
        break;
      }
    }
    active.push(node);
  };
  const reconstruct = (): void => {
    for (let i = active.lastIndexOf(null) + 1; i < active.length; i++) {
      budget.charge("work", stack.length + 1);
      const a = active[i]!;
      if (!stack.includes(a)) {
        const n = clone(a);
        append(target(), n);
        push(n);
        active[i] = n;
      }
    }
  };
  const location = (): [HtmlNode, HtmlNode?] => {
    const name = current().name;
    if (
      name === "table" ||
      name === "tbody" ||
      name === "thead" ||
      name === "tfoot" ||
      name === "tr"
    ) {
      const table = stack[find("table")];
      if (table?.parent) return [table.parent, table];
    }
    return [target()];
  };
  const special = (node: HtmlNode): boolean =>
    node.namespace !== "html" ||
    blocks.has(node.name) ||
    specialHtmlElements.has(node.name);
  const adopt = (name: string): void => {
    // HTML's adoption-agency loop is deliberately capped at eight iterations.
    for (let outer = 0; outer < 8; outer++) {
      budget.charge("work", stack.length + active.length);
      let at = -1;
      for (let i = active.length - 1; i >= 0; i--) {
        if (active[i] === null) break;
        if (active[i]!.name === name) {
          at = i;
          break;
        }
      }
      if (at < 0) {
        pop(name);
        return;
      }
      const fmt = active[at]!;
      const index = stack.indexOf(fmt);
      if (index < 0) {
        active.splice(at, 1);
        return;
      }
      let blockIndex = -1;
      for (let i = index + 1; i < stack.length; i++)
        if (special(stack[i]!)) {
          blockIndex = i;
          break;
        }
      if (blockIndex < 0) {
        stack.length = index;
        active.splice(at, 1);
        return;
      }
      const block = stack[blockIndex]!;
      const ancestor = stack[index - 1]!;
      let bookmark = at;
      let last = block;
      let cursor = blockIndex;
      for (let inner = 1; cursor > index; inner++) {
        budget.charge("work", stack.length + active.length);
        cursor--;
        const node = stack[cursor]!;
        if (node === fmt) break;
        let activeIndex = active.indexOf(node);
        if (inner > 3 && activeIndex >= 0) {
          active.splice(activeIndex, 1);
          if (activeIndex < bookmark) bookmark--;
          activeIndex = -1;
        }
        if (activeIndex < 0) {
          stack.splice(cursor, 1);
          continue;
        }
        const replacement = clone(node);
        stack[cursor] = replacement;
        active[activeIndex] = replacement;
        if (last === block) bookmark = activeIndex + 1;
        append(replacement, last);
        last = replacement;
      }
      if (["table", "tbody", "tfoot", "thead", "tr"].includes(ancestor.name)) {
        const table = stack[find("table")];
        if (table?.parent) append(table.parent, last, table);
        else append(target(ancestor), last);
      } else append(target(ancestor), last);
      const replacement = clone(fmt);
      while (block.children.length) append(replacement, block.children[0]!);
      append(block, replacement);
      const old = active.indexOf(fmt);
      active.splice(old, 1);
      if (old < bookmark) bookmark--;
      active.splice(bookmark, 0, replacement);
      stack.splice(stack.indexOf(fmt), 1);
      stack.splice(stack.indexOf(block) + 1, 0, replacement);
    }
  };
  const text = (data: string): void => {
    if (!data) return;
    if (mode !== "frameset" && mode !== "afterFrameset") reconstruct();
    const [parent, before] = allSpace(data) ? [target(), undefined] : location();
    const last = before ? before.previousSibling : parent.children[parent.children.length - 1];
    if (last?.kind === "text") {
      budget.charge("retainedBytes", data.length * 2);
      last.data += data;
    } else append(parent, make("text", "", data), before);
  };
  let token: HtmlToken | undefined;
  while ((token = yield {
    raw: current().namespace === "html" &&
      (rawElements.has(current().name) || current().name === "title" || current().name === "textarea")
      ? current().name : undefined,
    foreign: current().namespace !== "html"
  })) {
    budget.charge("work", stack.length + active.length + 1);
    if (token.kind === "doctype") {
      if (initial) {
        quirks = token.quirks;
        initial = false;
        append(document, make("doctype", "", token.data), html);
      }
      continue;
    }
    if (token.kind === "comment") {
      append(
        mode === "beforeHead" || mode === "afterHtml" || mode === "afterFramesetHtml" ? document : mode === "afterBody" ? html : target(),
        make("comment", "", token.data),
        mode === "beforeHead" ? html : undefined
      );
      continue;
    }
    if (initial && token.kind === "text" && allSpace(token.data)) continue;
    initial = false;
    if (token.kind === "text") {
      if ((mode === "frameset" || mode === "afterFrameset" || mode === "afterFramesetHtml") && current().name !== "noframes") {
        let whitespace = "";
        for (const character of token.data) {
          budget.charge("work", 1);
          if (htmlSpace(character)) whitespace += character;
        }
        text(whitespace);
        continue;
      }
      if ((mode === "afterBody" || mode === "afterHtml") && !allSpace(token.data)) mode = "body";
      if (mode === "beforeHead") {
        if (allSpace(token.data)) continue;
        enterBody();
      }
      if (mode === "head" && current() === head && !allSpace(token.data)) {
        enterBody();
      }
      let data = token.data;
      if (mode === "afterHead" && current() === html) {
        let prefix = 0;
        while (htmlSpace(data[prefix] ?? "")) {
          budget.charge("work", 1);
          prefix++;
        }
        if (prefix) text(data.slice(0, prefix));
        if (prefix === data.length) continue;
        data = data.slice(prefix);
        enterBody();
      }
      if (current().name === "colgroup" && !allSpace(data)) {
        let prefix = 0;
        while (htmlSpace(data[prefix] ?? "")) {
          budget.charge("work", 1);
          prefix++;
        }
        if (prefix) text(data.slice(0, prefix));
        data = data.slice(prefix);
        stack.pop();
      }
      if (
        (current().name === "pre" ||
          current().name === "textarea" ||
          current().name === "listing") &&
        current().children.length === 0 &&
        data.startsWith("\n")
      )
        data = data.slice(1);
      if (current().namespace === "html" && !rawElements.has(current().name))
        data = data.includes("\0") ? data.replaceAll("\0", "") : data;
      if (mode === "body" && !rawElements.has(current().name) &&
        current().name !== "title" && current().name !== "textarea" && !allSpace(data)) framesetOk = false;
      text(data);
      continue;
    }
    let t = token as Extract<HtmlToken, { name: string }>;
    let name = t.name;
    if ((mode === "frameset" || mode === "afterFrameset" || mode === "afterFramesetHtml") && current().name !== "noframes") {
      if (mode === "frameset" && t.kind === "end" && name === "frameset") {
        stack.pop();
        if (current().name !== "frameset") mode = "afterFrameset";
        continue;
      }
      if (mode === "afterFrameset" && t.kind === "end" && name === "html") {
        mode = "afterFramesetHtml";
        continue;
      }
      if (t.kind !== "start" || !(name === "html" || name === "noframes" ||
        mode === "frameset" && (name === "frameset" || name === "frame"))) continue;
    }
    if (mode === "afterBody" && t.kind === "end" && name === "html") {
      mode = "afterHtml";
      continue;
    }
    if ((mode === "afterBody" || mode === "afterHtml") && !(t.kind === "start" && name === "html"))
      mode = "body";
    if (current().namespace === "html" && current().name === "colgroup" &&
      name !== "col" && name !== "template" && name !== "colgroup") stack.pop();
    if (t.kind === "start" && captionBreakingElements.has(name)) {
      const caption = inScope(["caption"]);
      if (caption > 0) {
        stack.length = caption;
        clearFormatting();
      }
    }
    if (
      find("select") >= 0 &&
      !["option", "optgroup", "select", "script", "template"].includes(name)
    ) {
      if (tableCloseElements.has(name) || name === "caption") {
        const table = find("table");
        // In select in table: unmatched end tags leave the select open.
        if (table <= find("template") || (t.kind === "end" && find(name) < table)) continue;
        pop("select");
      } else if (["input", "keygen", "textarea"].includes(name) && t.kind === "start") pop("select");
      else continue;
    }
    if (t.kind === "start" && name === "select" && find("select") >= 0) {
      pop("select");
      continue;
    }
    if (t.kind === "start" && name === "html") {
      mergeAttributes(html, t.attributes);
      continue;
    }
    if (t.kind === "start" && name === "head" && mode === "beforeHead") {
      mode = "head";
      stack.push(head);
      head.attributes = t.attributes;
      continue;
    }
    if (name === "head" && mode !== "beforeHead" && !(t.kind === "end" && mode === "head")) continue;
    if (t.kind === "end" && name === "head") {
      stack.length = 1;
      mode = "afterHead";
      continue;
    }
    if (mode === "beforeHead") {
      if (t.kind === "start" && headElements.has(name)) {
        mode = "head";
        stack.push(head);
      } else {
        mode = "afterHead";
      }
    }
    if (mode === "head" && current() === head && t.kind === "start" && !headElements.has(name)) {
      stack.length = 1;
      mode = "afterHead";
    }
    const lateHeadElement = mode === "afterHead" && current() === html &&
      t.kind === "start" && headElements.has(name) && name !== "noscript";
    if (mode === "afterHead" && current() === html && !lateHeadElement) {
      if (t.kind === "end" && !["body", "html", "br"].includes(name)) continue;
      if (name !== "frameset") enterBody();
    }
    if (t.kind === "start" && name === "body") {
      if (body) {
        framesetOk = false;
        mergeAttributes(body, t.attributes);
      }
      continue;
    }
    if (t.kind === "end" && name === "br" && current().namespace === "html")
      t = { ...t, kind: "start" };
    if (t.kind === "end") {
      if (name === "body" || name === "html") {
        if (inScope(["body"]) >= 0) mode = name === "body" ? "afterBody" : "afterHtml";
        continue;
      }
      if (tableCloseElements.has(name)) {
        if (find(name) >= 0) {
          closeCell();
          if (name !== "td" && name !== "th") pop(name);
        }
        continue;
      }
      if (name === "form" && find("template") < 0) {
        const node: HtmlNode | null = form;
        form = null;
        const index = node ? inScope(["form"]) : -1;
        if (index > 0 && stack[index] === node) {
          while (true) {
            budget.charge("work", 1);
            const currentNode = current();
            if (currentNode.namespace !== "html" ||
              !["dd", "dt", "li", "optgroup", "option", "p", "rb", "rp", "rt", "rtc"].includes(currentNode.name)) break;
            stack.pop();
          }
          stack.splice(index, 1);
        }
        continue;
      }
      if (["caption", "object", "applet", "marquee"].includes(name)) {
        const index = inScope([name]);
        if (index > 0) {
          stack.length = index;
          clearFormatting();
        }
        continue;
      }
      if (formatting.has(name)) {
        adopt(name);
        continue;
      }
      if (name === "template") {
        pop(name);
        clearFormatting();
        continue;
      }
      if (name === "p" && inScope(["p"], ["button"]) < 0) {
        const p = make("element", "p");
        append(target(), p);
        continue;
      }
      if (headingElements.has(name)) {
        const index = inScope(headings);
        if (index > 0) stack.length = index;
        continue;
      }
      if (blocks.has(name) || endScopeExtraElements.has(name)) {
        const index = inScope([name], name === "li" ? ["ol", "ul"] : name === "p" ? ["button"] : []);
        if (index > 0) stack.length = index;
      } else {
        for (let i = stack.length - 1; i > 0; i--) {
          budget.charge("work", 1);
          const node = stack[i]!;
          if (node.name === (node.namespace === "svg" ? (svgNames[name] ?? name) : name)) {
            stack.length = i;
            break;
          }
          if (special(stack[i]!)) break;
        }
      }
      continue;
    }
    let ns: HtmlNamespace = current().namespace;
    if (
      (ns === "svg" && ["foreignObject", "desc", "title"].includes(current().name)) ||
      (ns === "mathml" &&
        ["mi", "mo", "mn", "ms", "mtext"].includes(current().name) &&
        name !== "mglyph" &&
        name !== "malignmark") ||
      (ns === "mathml" &&
        current().name === "annotation-xml" &&
        current().attributes.some(
          (a) =>
            a.name === "encoding" &&
            ["text/html", "application/xhtml+xml"].includes(a.value.toLowerCase())
        ))
    )
      ns = "html";
    let fontBreakout = false;
    if (ns !== "html" && name === "font") {
      for (const attribute of t.attributes) {
        budget.charge("work", 1);
        if (attribute.namespace === "none" && ["color", "face", "size"].includes(attribute.name)) {
          fontBreakout = true;
          break;
        }
      }
    }
    if (
      ns !== "html" &&
      (fontBreakout || [
        "b",
        "big",
        "blockquote",
        "body",
        "br",
        "center",
        "code",
        "dd",
        "div",
        "dl",
        "dt",
        "em",
        "embed",
        "h1",
        "h2",
        "h3",
        "h4",
        "h5",
        "h6",
        "head",
        "hr",
        "i",
        "img",
        "li",
        "listing",
        "menu",
        "meta",
        "nobr",
        "ol",
        "p",
        "pre",
        "ruby",
        "s",
        "small",
        "span",
        "strong",
        "strike",
        "sub",
        "sup",
        "table",
        "tt",
        "u",
        "ul",
        "var"
      ].includes(name))
    ) {
      while (current().namespace !== "html") {
        budget.charge("work", 1);
        stack.pop();
      }
      ns = "html";
    }
    if (name === "svg") ns = "svg";
    if (name === "math") ns = "mathml";
    const tableForm = ns === "html" && name === "form" &&
      ["table", "tbody", "thead", "tfoot", "tr"].includes(current().name);
    if (tableForm && (form || find("template") >= 0)) continue;
    if (ns === "html") {
      if (name === "frameset" && mode !== "frameset") {
        if (mode !== "afterHead" && (mode !== "body" || !framesetOk || !body)) continue;
        if (body) {
          budget.charge("work", body.parent?.children.length ?? 0);
          unlink(body);
        }
        stack.length = 1;
        mode = "frameset";
      }
      if (name === "image") name = "img";
      if (name === "frame" && mode !== "frameset") continue;
      if (["caption", "col", "colgroup", "tbody", "td", "tfoot", "th", "thead", "tr"].includes(name) &&
        find("table") < 0 && find("template") < 0) continue;
      if (name === "form" && form && find("template") < 0) continue;
      if (blocks.has(name) || (name === "table" && !quirks) || name === "hr" || name === "xmp") {
        const index = inScope(["p"], ["button"]);
        if (index > 0) stack.length = index;
      }
      if (name === "li") {
        const index = inScope(["li"], ["ol", "ul"]);
        if (index > 0) stack.length = index;
      }
      if (headingElements.has(name) && headingElements.has(current().name)) stack.pop();
      if (name === "button") {
        const index = inScope(["button"]);
        if (index > 0) stack.length = index;
        reconstruct();
      }
      if (name === "dt" || name === "dd") {
        pop("dt");
        pop("dd");
      }
      if (["rb", "rtc", "rp", "rt"].includes(name) && inScope(["ruby"]) > 0) {
        while (true) {
          budget.charge("work", 1);
          const node = current();
          if (node.namespace !== "html" ||
            !["dd", "dt", "li", "optgroup", "option", "p", "rb", "rp", "rt", "rtc"].includes(node.name) ||
            (node.name === "rtc" && (name === "rp" || name === "rt"))) break;
          stack.pop();
        }
      }
      if (name === "option") pop("option");
      if (name === "optgroup") {
        if (current().name === "option") stack.pop();
        if (current().name === "optgroup") stack.pop();
      }
      if (name === "tr") {
        closeCell();
        pop("tr");
        if (current().name === "table") {
          const section = make("element", "tbody");
          append(target(), section);
          push(section);
        }
      }
      if (name === "td" || name === "th") {
        closeCell();
        if (current().name === "table") {
          const section = make("element", "tbody");
          append(target(), section);
          push(section);
        }
        if (["tbody", "thead", "tfoot"].includes(current().name)) {
          const row = make("element", "tr");
          append(target(), row);
          push(row);
        }
      }
      if (name === "tbody" || name === "thead" || name === "tfoot") {
        closeCell();
        pop("tr");
        if (["tbody", "thead", "tfoot"].includes(current().name)) stack.pop();
      }
      if (name === "col" && current().name === "table") {
        const group = make("element", "colgroup");
        append(target(), group);
        push(group);
      }
      if (
        name === "a" &&
        active.slice(active.lastIndexOf(null) + 1).some((node) => node?.name === "a")
      )
        adopt("a");
      if (formatting.has(name) || ["object", "applet", "marquee", "xmp"].includes(name)) reconstruct();
      if (name === "nobr" && inScope(["nobr"]) > 0) {
        adopt("nobr");
        reconstruct();
      }
    }
    const node = make("element", ns === "svg" ? (svgNames[name] ?? name) : name, "", ns);
    node.attributes = t.attributes;
    budget.charge(
      "retainedBytes",
      node.attributes.reduce((sum, a) => sum + 64 + (a.name.length + a.value.length) * 2, 0)
    );
    if (ns !== "html")
      for (const a of node.attributes) {
        if (ns === "svg") a.name = svgAttributes[a.name] ?? a.name;
        if (ns === "mathml" && a.name === "definitionurl") a.name = "definitionURL";
        const colon = a.name.indexOf(":");
        const prefix = a.name.slice(0, colon);
        if (colon > 0 && ["xml", "xmlns", "xlink"].includes(prefix))
          a.namespace = prefix as "xml" | "xmlns" | "xlink";
        else if (a.name === "xmlns") a.namespace = "xmlns";
      }
    let hiddenInput = false;
    if (ns === "html" && name === "input") {
      for (const attribute of node.attributes) {
        budget.charge("work", 1 + attribute.name.length);
        if (attribute.namespace === "none" && attribute.name === "type") {
          budget.charge("work", attribute.value.length);
          hiddenInput = attribute.value.length === 6 && asciiLower(attribute.value) === "hidden";
          break;
        }
      }
    }
    if (ns === "html" && (framesetBlockingElements.has(name) || name === "input" && !hiddenInput)) framesetOk = false;
    const [parent, before] =
      lateHeadElement ? [head, undefined] :
      ns === "html" && !tableForm && !hiddenInput && !tableAllowedElements.has(name) ? location() : [target(), undefined];
    append(parent, node, before);
    if (name === "form" && ns === "html" && find("template") < 0) form = node;
    if (["object", "applet", "marquee"].includes(name) && ns === "html") {
      budget.charge("retainedBytes", 8);
      active.push(null);
    }
    if (["caption", "td", "th"].includes(name) && ns === "html") active.push(null);
    if (name === "template" && ns === "html") {
      node.templateContents = make("fragment");
      active.push(null);
    }
    if (tableForm || (ns === "html" && voidElements.has(name)) || (ns !== "html" && t.selfClosing)) continue;
    push(node);
    if (ns === "html" && formatting.has(name)) addFormatting(node);
  }
  if (!body && mode !== "frameset" && mode !== "afterFrameset" && mode !== "afterFramesetHtml") enterBody();
  return expose(document, budget);
}
