import { attr, escape, invalid, type loadShared } from "./masters.js";
import {
  modernCommentAuthors,
  modernCommentRecords,
  type ModernCommentRecord
} from "./modern-comments.js";
import type { MutateCommentsOptions } from "./comments.js";
import { SelectionError } from "./selectors.js";
import type { XmlElement } from "./xml.js";

const namespace = "http://schemas.microsoft.com/office/powerpoint/2018/8/main";
const drawing = "http://schemas.openxmlformats.org/drawingml/2006/main";
type State = Awaited<ReturnType<typeof loadShared>>;

function authorFor(state: State, options: MutateCommentsOptions): string {
  const matches = modernCommentAuthors(state).filter((author) =>
    options.authorId === undefined ? author.name === options.author : author.id === options.authorId
  );
  if (matches.length > 1) throw new SelectionError("ambiguous-selection");
  const author = matches[0];
  if (!author) invalid("Modern comments require an existing author identity.");
  if (
    (options.author !== undefined && options.author !== author.name) ||
    (options.initials !== undefined && options.initials !== (author.initials ?? ""))
  )
    invalid("An existing author identity has different details.");
  return author.id;
}
function paragraphs(text: string): string[] {
  return text
    .split("\n")
    .map(
      (line) =>
        `<a:p xmlns:a="${drawing}"><a:r><a:t xml:space="preserve">${escape(line)}</a:t></a:r></a:p>`
    );
}

export function addModernComment(state: State, part: string, options: MutateCommentsOptions): void {
  const authorId = authorFor(state, options);
  const used = new Set<string>();
  function collect(rows: readonly ModernCommentRecord[]): void {
    for (const row of rows) {
      used.add(row.id.toUpperCase());
      collect(row.replies);
    }
  }
  collect(modernCommentRecords(state, state.index.slides));
  let counter = 1;
  const identity = () => `{00000000-0000-0000-0000-${String(counter).padStart(12, "0")}}`;
  while (used.has(identity())) counter++;
  const doc = state.doc(part);
  state.save(
    part,
    doc.spliceChildren(doc.root, doc.root.children.length, 0, [
      `<m:cm xmlns:m="${namespace}" id="${identity()}" authorId="${escape(authorId)}" created="${escape(options.timestamp!)}"><m:pos x="${options.left ?? 0}" y="${options.top ?? 0}"/><m:txBody xmlns:a="${drawing}"><a:bodyPr/><a:lstStyle/>${paragraphs(options.text!).join("")}</m:txBody></m:cm>`
    ])
  );
}

export function editModernComment(
  state: State,
  record: ModernCommentRecord,
  action: "set" | "remove",
  options: MutateCommentsOptions
): void {
  let doc = state.doc(record.part);
  function find(
    node: XmlElement = doc.root,
    parent?: XmlElement
  ): { node: XmlElement; parent: XmlElement } | undefined {
    if (
      parent &&
      node.name.namespace === namespace &&
      ["cm", "reply"].includes(node.name.localName) &&
      attr(node, "id") === record.id
    )
      return { node, parent };
    for (const child of node.children) {
      const match = find(child, node);
      if (match) return match;
    }
    return undefined;
  }
  const { parent } = find()!;
  let { node } = find()!;
  if (action === "remove") {
    state.save(record.part, doc.spliceChildren(parent, parent.children.indexOf(node), 1, []));
    return;
  }
  const attributes = [];
  if (options.author !== undefined || options.authorId !== undefined)
    attributes.push({ namespace: "", localName: "authorId", value: authorFor(state, options) });
  if (options.timestamp !== undefined)
    attributes.push({ namespace: "", localName: "created", value: options.timestamp });
  if (attributes.length) doc = doc.merge(node, { attributes });
  if (options.text !== undefined) {
    node = find()!.node;
    const body = node.children.find(
      (child) => child.name.namespace === namespace && child.name.localName === "txBody"
    );
    if (body) {
      // Retain body properties and opaque metadata; replace only the requested text paragraphs.
      let updated = doc.subtree(body);
      for (let i = updated.root.children.length - 1; i >= 0; i--)
        if (
          updated.root.children[i]!.name.namespace === drawing &&
          updated.root.children[i]!.name.localName === "p"
        )
          updated = updated.spliceChildren(updated.root, i, 1, []);
      updated = updated.spliceChildren(
        updated.root,
        updated.root.children.length,
        0,
        paragraphs(options.text)
      );
      doc = doc.spliceChildren(node, node.children.indexOf(body), 1, [
        updated.markup(updated.root, true)
      ]);
    } else {
      const at = node.children.findIndex(
        (child) => child.name.namespace === namespace && child.name.localName === "extLst"
      );
      doc = doc.spliceChildren(node, at < 0 ? node.children.length : at, 0, [
        `<m:txBody xmlns:m="${namespace}" xmlns:a="${drawing}"><a:bodyPr/><a:lstStyle/>${paragraphs(options.text).join("")}</m:txBody>`
      ]);
    }
  }
  if (options.left !== undefined || options.top !== undefined) {
    node = find()!.node;
    const pos = node.children.find(
      (child) => child.name.namespace === namespace && child.name.localName === "pos"
    );
    doc = pos
      ? doc.merge(pos, {
          attributes: [
            { namespace: "", localName: "x", value: String(options.left ?? record.left) },
            { namespace: "", localName: "y", value: String(options.top ?? record.top) }
          ]
        })
      : doc.spliceChildren(node, 0, 0, [
          `<m:pos xmlns:m="${namespace}" x="${options.left ?? record.left}" y="${options.top ?? record.top}"/>`
        ]);
  }
  state.save(record.part, doc);
}
