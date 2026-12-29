import type { CST, Node, YAMLMap } from "yaml";
import type { Candidate, NativeDocument, YamlModule } from "./nodes.js";
import type { NativeWork } from "./native-work.js";

// The YAML library and Mike yq attach block collection headers differently.
// Use the retained CST to distinguish inline key comments from child headers.
export async function recordComments(node: Node, prefix: readonly CST.Token[], input: string | undefined, yaml: YamlModule, work: NativeWork): Promise<void> {
  const normalize = (text: string) => text.split("\n").map(line => line.startsWith("# ") ? line.slice(2) : line).join("\n");
  const comments = async (tokens: readonly CST.Token[]): Promise<string> => {
    const parts: string[] = [];
    let lineStart = true;
    let skipNewline = false;
    for (const token of tokens) {
      { const t = work.tick(); if (t) await t; }
      if (token.type === "comment" && lineStart) parts.push(token.source);
      else if (token.type === "newline") {
        if (parts.length && !skipNewline) parts.push("\n");
        lineStart = true;
        skipNewline = false;
      } else if (token.type === "doc-start" || token.type === "directive") skipNewline = true;
      else if (token.type === "seq-item-ind") lineStart = true;
      else if (token.type !== "space") lineStart = false;
    }
    const text = parts.join("");
    return normalize(text.endsWith("\n") ? text.slice(0, -1) : text);
  };
  // The first document exposes yq's leading-content preprocessing, including
  // directives and original line endings. Later headers follow YAML node rules.
  let head = "";
  if (input !== undefined) {
    const parts: string[] = [];
    let offset = 0;
    let remainder = "";
    while (offset < input.length || remainder) {
      const newline = input.indexOf("\n", offset);
      const end = newline < 0 ? input.length : newline + 1;
      const line = remainder + input.slice(offset, end);
      { const t = work.tick(line.length + 1); if (t) await t; }
      offset = end;
      remainder = "";
      const content = line.endsWith("\r\n") ? line.slice(0, -2) : line.endsWith("\n") ? line.slice(0, -1) : line;
      const trimmed = content.trimStart();
      if (trimmed.trimEnd() === "---") continue;
      if (trimmed.startsWith("---") && (trimmed[3] === " " || trimmed[3] === "\t")) {
        remainder = trimmed.slice(3).trimStart();
        continue;
      }
      if (!trimmed || trimmed.startsWith("#") || trimmed.startsWith("%YAML")) parts.push(line);
      else break;
    }
    const text = parts.join("");
    head = normalize(text.endsWith("\n") ? text.slice(0, -1) : text);
  } else head = await comments(prefix);
  const visit = async (current: Node, leading: string, documentRoot = false): Promise<void> => {
    { const t = work.tick(); if (t) await t; }
    const token = current.srcToken;
    const block = token?.type === "block-map" || token?.type === "block-seq";
    if (leading && (!block || documentRoot)) work.headComments.set(current, leading);
    const inherited = block && !documentRoot ? leading : "";
    const combine = (head: string) => inherited && head ? `${inherited}\n${head}` : inherited || head;
    if (yaml.isMap(current) && (token?.type === "block-map" || token?.type === "flow-collection")) {
      for (let index = 0; index < current.items.length; index++) {
        const pair = current.items[index]!;
        const item = token.items[index];
        if (!item) continue;
        if (yaml.isNode(pair.key) && yaml.isCollection(pair.value) && !pair.value.flow) {
          let inline = true;
          for (const token of item.sep ?? []) {
            { const t = work.tick(); if (t) await t; }
            if (token.type === "map-value-ind") { inline = true; continue; }
            if (token.type === "newline") { inline = false; continue; }
            if (token.type === "space") continue;
            if (token.type === "comment") {
              if (!inline) continue;
              const text = token.source.slice(1);
              const header = pair.value.commentBefore ?? "";
              if (header !== text && !header.startsWith(`${text}\n`)) continue;
              pair.key.comment = pair.key.comment ? `${pair.key.comment}\n${text}` : text;
              // YAML stores the inline comment at the start of the value's
              // header. Move only that line so edits cannot duplicate it.
              const remaining = header.slice(text.length);
              pair.value.commentBefore = remaining.replace(/^\n/, "") || null;
              continue;
            }
            break;
          }
        }
        const head = await comments(item.start);
        if (yaml.isNode(pair.key)) await visit(pair.key, index === 0 ? combine(head) : head);
        if (yaml.isNode(pair.value)) await visit(pair.value, await comments(item.sep ?? []));
      }
    } else if (yaml.isSeq(current) && (token?.type === "block-seq" || token?.type === "flow-collection")) {
      for (let index = 0; index < current.items.length; index++) {
        const child = current.items[index];
        const item = token.items[index];
        if (yaml.isNode(child) && item) {
          const head = await comments(item.start);
          await visit(child, index === 0 ? combine(head) : head);
        }
      }
    }
  };
  await visit(node, head, input !== undefined);
}

// yaml stores a mapping key's footer on the following key (or its document).
function footer(candidate: Candidate, yaml: YamlModule, work: NativeWork): { owner: { comment?: string | null; commentBefore?: string | null }; field: "comment" | "commentBefore"; text: string } | undefined {
  const node = candidate.keyNode && candidate.ancestry && yaml.isNode(candidate.ancestry.key) ? candidate.ancestry.key : candidate.node;
  const document = candidate.document;
  const parent = candidate.parent ?? (candidate.keyNode && yaml.isCollection(candidate.ancestry?.parent.node) ? candidate.ancestry.parent.node : undefined);
  const slot = candidate.slot ?? (yaml.isMap(parent) ? parent.items.findIndex(pair => pair.key === node) : undefined);
  if (parent && slot !== undefined) {
    if (yaml.isMap(parent) && parent.items[slot]?.key !== node) return undefined;
    const next = yaml.isMap(parent) ? parent.items[slot + 1]?.key : parent.items[slot + 1];
    if (yaml.isNode(next)) {
      const text = next.commentBefore ?? "";
      const split = text.indexOf("\n\n");
      if (split >= 0 || text.endsWith("\n")) return { owner: next, field: "commentBefore", text: split >= 0 ? text.slice(0, split) : text.slice(0, -1) };
      return undefined;
    }
    if (parent !== document.doc.contents) return parent.comment ? { owner: parent, field: "comment", text: parent.comment } : undefined;
    if (work.documentFootCommentNodes.get(document.doc) !== node) return undefined;
  } else if (yaml.isCollection(node) && !node.flow
    && (node !== document.doc.contents || work.documentFootCommentNodes.has(document.doc))) return undefined;
  return document.doc.comment ? { owner: document.doc, field: "comment", text: document.doc.comment } : undefined;
}

export function readComment(candidate: Candidate, name: string, yaml: YamlModule, work: NativeWork): string {
  const edits = work.commentEdits.get(candidate.node);
  const edited = name === "head_comment" ? edits?.head_comment : name === "line_comment" ? edits?.line_comment : edits?.foot_comment;
  if (edited !== undefined) return edited.split("\n").map(line => line.startsWith("# ") ? line.slice(2) : line).join("\n");
  if (name === "head_comment") return work.headComments.get(candidate.node) ?? "";
  const text = name === "foot_comment" ? footer(candidate, yaml, work)?.text ?? ""
    : yaml.isCollection(candidate.node) && !candidate.node.flow ? "" : candidate.node.comment ?? "";
  return text ? text.split("\n").map(line => line.startsWith(" ") ? line.slice(1) : `#${line}`).join("\n") : "";
}

// Sequence transforms clone nodes, but a root footer lives on the document.
// Retain it as node metadata without mutating the source or copying child footers.
export async function copyDocumentFootComment(source: Candidate, node: Node, yaml: YamlModule, work: NativeWork): Promise<void> {
  if (source.node !== source.document.doc.contents || !yaml.isSeq(source.node)
    || work.commentEdits.get(node)?.foot_comment !== undefined) return;
  const text = footer(source, yaml, work)?.text;
  if (!text) return;
  { const t = work.tick(text.length + 1); if (t) await t; }
  work.commentEdits.set(node, {
    ...work.commentEdits.get(node),
    foot_comment: readComment(source, "foot_comment", yaml, work),
  });
}

// Before removing entries, keep each footer on its owning key. The existing
// comment metadata follows clones and is rendered only for surviving keys.
export async function detachMapFootComments(parent: YAMLMap, document: NativeDocument, yaml: YamlModule, work: NativeWork): Promise<void> {
  for (let slot = 0; slot < parent.items.length; slot++) {
    { const t = work.tick(); if (t) await t; }
    const key = parent.items[slot]!.key;
    if (!yaml.isNode(key) || work.commentEdits.get(key)?.foot_comment !== undefined) continue;
    const next = parent.items[slot + 1]?.key;
    if (yaml.isNode(next)) {
      if (next.spaceBefore) continue;
    } else if (parent === document.doc.contents) {
      if (work.documentFootCommentNodes.get(document.doc) !== key) continue;
    } else {
      const token = parent.srcToken;
      if (token?.type !== "block-map" || token.items.at(-2)?.key !== key.srcToken
        || token.items.at(-1)?.start.find(token => token.type !== "space")?.type !== "comment") continue;
    }
    const source = footer({ node: key, parent, slot, document }, yaml, work);
    if (!source) continue;
    const text = source.text.split("\n\n", 1)[0]!;
    { const t = work.tick(text.length + 1); if (t) await t; }
    source.owner[source.field] = (source.owner[source.field] ?? "").slice(text.length).replace(/^\n+/, "") || null;
    work.commentEdits.set(key, {
      ...work.commentEdits.get(key),
      foot_comment: text.split("\n").map(line => line.startsWith(" ") ? line.slice(1) : `#${line}`).join("\n"),
    });
    if (parent === document.doc.contents && !next) work.documentFootCommentNodes.delete(document.doc);
  }
}

export async function assignComment(candidate: Candidate, name: string, text: string, yaml: YamlModule, work: NativeWork): Promise<void> {
  const tick = work.tick(text.length + 1); if (tick) await tick;
  if (candidate.keyNode && candidate.ancestry && yaml.isNode(candidate.ancestry.key)) {
    candidate = { ...candidate, node: candidate.ancestry.key };
  }
  const edits = { ...work.commentEdits.get(candidate.node) };
  if (name === "comments" || name === "head_comment") {
    edits.head_comment = text;
    work.headComments.set(candidate.node, text);
    candidate.node.commentBefore = null;
    if (candidate.isDocumentRoot) {
      candidate.document.doc.commentBefore = null;
      const leading = yaml.isMap(candidate.node) ? candidate.node.items[0]?.key : yaml.isSeq(candidate.node) ? candidate.node.items[0] : undefined;
      if (yaml.isNode(leading)) leading.commentBefore = null;
      work.documentContentComments.delete(candidate.document.doc);
    }
  }
  if (name === "comments" || name === "line_comment") {
    edits.line_comment = text;
    candidate.node.comment = null;
  }
  if (name === "comments" || name === "foot_comment") {
    const source = footer(candidate, yaml, work);
    if (source) source.owner[source.field] = (source.owner[source.field] ?? "").slice(source.text.length).trimStart() || null;
    edits.foot_comment = text;
  }
  work.commentEdits.set(candidate.node, edits);
}

// Translate edited yq metadata only on the output clone. Evaluation retains the
// original node identities and the independent head/line/foot attributes.
export async function formatCommentEdits(doc: import("yaml").Document<Node>, yaml: YamlModule, work: NativeWork): Promise<void> {
  const comment = (text: string) => text.split("\n").map(line => line.startsWith("#") ? line.slice(1) : line ? ` ${line}` : "").join("\n");
  const pending: { node: Node; next?: Node | undefined; value?: boolean; container?: Node; followingValue?: Node | undefined; keyLineTarget?: Node | null }[] = [{ node: doc.contents! }];
  while (pending.length) {
    const { node, next, value, container, followingValue, keyLineTarget } = pending.pop()!;
    const tick = work.tick(); if (tick) await tick;
    const edits = work.commentEdits.get(node);
    const block = yaml.isCollection(node) && !node.flow;
    if (edits) {
      if (edits.head_comment !== undefined && (!value || block)) node.commentBefore = comment(edits.head_comment) || null;
      let remainingLine = "";
      if (edits.line_comment !== undefined) {
        const target = keyLineTarget !== undefined ? keyLineTarget : block ? followingValue : node;
        const lines = comment(edits.line_comment).split("\n");
        const first = lines.shift();
        // Assignment already cleared the original comment. An empty edit must
        // not erase a key comment deferred to this value during rendering.
        if (target && first) target.comment = first;
        remainingLine = lines.join("\n");
      }
      let tail = edits.foot_comment ? comment(edits.foot_comment) : "";
      if (tail && next && !block) tail += "\n";
      if (value && !block && edits.head_comment) tail += (tail ? "\n" : "") + comment(edits.head_comment);
      if (remainingLine) tail = `\n${remainingLine}` + (tail ? `\n${tail}` : "");
      if (tail) {
        if (node === doc.contents && yaml.isCollection(node) && node.flow) {
          // A flow node's comment is inline. Render its footer separately so
          // neither a one-line footer nor an existing line comment changes kind.
          const stringify = node.toString.bind(node);
          node.toString = (context, onComment, onChompKeep) => {
            const text = stringify(context, onComment, onChompKeep);
            if (!context) return text;
            onComment?.();
            const inline = node.comment ? ` ${context.options.commentString(node.comment)}` : "";
            return `${text}${inline}\n${context.options.commentString(tail)}`;
          };
        } else if (next && !block) {
          next.commentBefore = tail + (next.commentBefore ? `\n${next.commentBefore}` : "");
          if (keyLineTarget !== undefined && remainingLine) next.spaceBefore = true;
        } else {
          const owner = container ?? node;
          owner.comment = (owner.comment ? `${owner.comment}\n` : "") + tail;
        }
      }
    }
    if (yaml.isMap(node)) {
      let keyLineTarget: Node | null = null;
      for (let index = node.items.length - 1; index >= 0; index--) {
        const pair = node.items[index]!;
        const following = node.items[index + 1];
        const next = yaml.isNode(following?.key) ? following.key : undefined;
        if (yaml.isNode(pair.value)) pending.push({ node: pair.value, next, value: true, container: node, followingValue: yaml.isNode(following?.value) ? following.value : undefined });
        // Native key comments wait for a scalar without its own line comment,
        // or a block collection header. Flow collections leave them pending.
        if (yaml.isCollection(pair.value)) {
          if (!pair.value.flow) keyLineTarget = yaml.isNode(pair.key) ? pair.key : null;
        } else if (yaml.isNode(pair.value) && !pair.value.comment && !work.commentEdits.get(pair.value)?.line_comment) {
          keyLineTarget = pair.value;
        }
        if (yaml.isNode(pair.key)) pending.push({ node: pair.key, next, container: node, keyLineTarget });
      }
    } else if (yaml.isSeq(node)) {
      for (let index = node.items.length - 1; index >= 0; index--) {
        const child = node.items[index], next = node.items[index + 1];
        if (yaml.isNode(child)) pending.push({ node: child, next: yaml.isNode(next) ? next : undefined, container: node });
      }
    }
  }
}
