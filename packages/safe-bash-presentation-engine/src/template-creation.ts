import type { CreatePresentationOptions } from "./creation.js";
import { OfficeError } from "./errors.js";
import { attr, child, escape, loadShared, nextRel, relPart } from "./masters.js";
import { relativePartReference, asciiKey } from "./package-uri.js";
import type { ArchiveMember } from "./package-writer.js";
import type { SelectionContext } from "./selectors.js";
import { parseXmlPart } from "./xml.js";

export async function createFromTemplate(
  options: CreatePresentationOptions,
  authored: readonly ArchiveMember[],
  context: SelectionContext
): Promise<Uint8Array> {
  const state = await loadShared(options.template!, context);
  const { p, r, main } = state;
  if (p !== "http://schemas.openxmlformats.org/presentationml/2006/main")
    throw new OfficeError(
      "unsupported-profile",
      "Strict template creation is not supported.",
      "validate-intent"
    );
  const generated = new Map(authored.map((member) => ["/" + member.name, member.bytes]));
  const document = (part: string) => parseXmlPart(generated.get(part)!, context.xmlLimits);
  let presentation = state.doc(main);
  let manifest = state.doc("/[Content_Types].xml");
  const contentNamespace = manifest.root.name.namespace;
  const override = (part: string, type: string) => {
    const index = manifest.root.children.findIndex(
      (node) => node.name.localName === "Override" && attr(node, "PartName") === part
    );
    manifest = manifest.spliceChildren(
      manifest.root,
      index < 0 ? manifest.root.children.length : index,
      index < 0 ? 0 : 1,
      [
        `<Override xmlns="${contentNamespace}" PartName="${escape(part)}" ContentType="${escape(type)}"/>`
      ]
    );
  };
  override(
    main,
    `application/vnd.openxmlformats-officedocument.presentationml.${{ pptx: "presentation", potx: "template", ppsx: "slideshow" }[options.kind ?? "pptx"]}.main+xml`
  );
  if (options.width !== undefined || options.height !== undefined) {
    const size = child(presentation.root, "sldSz");
    if (!size)
      throw new OfficeError("invalid-opc", "Template has no slide dimensions.", "validate-intent");
    presentation = presentation.merge(size, {
      attributes: [
        ...(options.width === undefined
          ? []
          : [{ namespace: "", localName: "cx", value: String(options.width) }]),
        ...(options.height === undefined
          ? []
          : [{ namespace: "", localName: "cy", value: String(options.height) }])
      ]
    });
  }
  const relationships = "http://schemas.openxmlformats.org/package/2006/relationships";
  const used = new Set(state.reader.names.map(asciiKey));
  const allocate = (stem: string, suffix: string) => {
    let count = 1;
    let part: string;
    do {
      part = `${stem}${count++}${suffix}`;
    } while (used.has(asciiKey(part)) || used.has(asciiKey(relPart(part))));
    used.add(asciiKey(part));
    used.add(asciiKey(relPart(part)));
    return part;
  };
  const core = document("/docProps/core.xml");
  if (core.root.children.length) {
    const coreEdges = state.index.inventory.relationships.filter(
      (edge) => edge.owner === "/" && edge.type === `${relationships}/metadata/core-properties`
    );
    if (coreEdges.length > 1 || coreEdges.some((edge) => edge.external || !edge.targetPart))
      throw new OfficeError(
        "invalid-opc",
        "Ambiguous template core properties.",
        "validate-intent"
      );
    let part = coreEdges[0]?.targetPart;
    if (part) {
      let properties = state.doc(part);
      for (const node of core.root.children) {
        const index = properties.root.children.findIndex(
          (existing) =>
            existing.name.namespace === node.name.namespace &&
            existing.name.localName === node.name.localName
        );
        properties = properties.spliceChildren(
          properties.root,
          index < 0 ? properties.root.children.length : index,
          index < 0 ? 0 : 1,
          [core.markup(node, true)]
        );
      }
      state.save(part, properties);
    } else {
      part = allocate("/docProps/core", ".xml");
      state.save(part, core);
      let rootRels = state.doc("/_rels/.rels");
      rootRels = rootRels.spliceChildren(rootRels.root, rootRels.root.children.length, 0, [
        `<Relationship xmlns="${relationships}" Id="${nextRel(rootRels)}" Type="${relationships}/metadata/core-properties" Target="${escape(part.slice(1))}"/>`
      ]);
      state.save("/_rels/.rels", rootRels);
      override(part, "application/vnd.openxmlformats-package.core-properties+xml");
    }
  }
  const slides = options.slides ?? [];
  if (slides.length) {
    const layouts = state.index.inventory.layouts;
    const layout =
      layouts.find((part) => attr(state.doc(part).root, "type") === "blank") ?? layouts[0];
    if (!layout)
      throw new OfficeError("missing-selection", "Template has no slide layout.", "select");
    let rels = state.doc(relPart(main));
    const list = child(presentation.root, "sldIdLst");
    const ids = new Set(list?.children.map((node) => Number(attr(node, "id"))) ?? []);
    const fragments: string[] = [];
    let nextId = 256;
    for (let index = 0; index < slides.length; index++) {
      if (context.signal?.aborted)
        throw new OfficeError("cancelled", "Operation cancelled.", "mutate");
      while (ids.has(nextId)) nextId++;
      if (nextId > 2147483647)
        throw new OfficeError("resource-limit", "Slide IDs exhausted.", "mutate");
      ids.add(nextId);
      const part = allocate("/ppt/slides/slide", ".xml");
      const id = nextRel(rels);
      state.changes.set(part, generated.get(`/ppt/slides/slide${index + 1}.xml`)!);
      const slideRels = document(`/ppt/slides/_rels/slide${index + 1}.xml.rels`);
      state.save(
        relPart(part),
        slideRels.merge(slideRels.root.children[0]!, {
          attributes: [
            {
              namespace: "",
              localName: "Target",
              value: relativePartReference(layout, part.slice(0, part.lastIndexOf("/")))
            }
          ]
        })
      );
      rels = rels.spliceChildren(rels.root, rels.root.children.length, 0, [
        `<Relationship xmlns="${relationships}" Id="${id}" Type="${r}/slide" Target="${escape(relativePartReference(part, main.slice(0, main.lastIndexOf("/"))))}"/>`
      ]);
      override(part, "application/vnd.openxmlformats-officedocument.presentationml.slide+xml");
      fragments.push(`<p:sldId xmlns:p="${p}" xmlns:r="${r}" id="${nextId++}" r:id="${id}"/>`);
    }
    if (list) presentation = presentation.spliceChildren(list, list.children.length, 0, fragments);
    else {
      const position = presentation.root.children.findIndex(
        (node) => node.name.namespace === p && node.name.localName === "sldSz"
      );
      presentation = presentation.spliceChildren(
        presentation.root,
        position < 0 ? presentation.root.children.length : position,
        0,
        [`<p:sldIdLst xmlns:p="${p}">${fragments.join("")}</p:sldIdLst>`]
      );
    }
    state.save(relPart(main), rels);
    for (const edge of state.index.inventory.relationships.filter(
      (edge) =>
        edge.owner === "/" &&
        edge.type === `${r}/extended-properties` &&
        !edge.external &&
        edge.targetPart
    )) {
      const app = state.doc(edge.targetPart!);
      const count = child(app.root, "Slides");
      if (count)
        state.save(
          edge.targetPart!,
          app.setText(count, String(state.index.slides.length + slides.length))
        );
    }
  }
  state.save(main, presentation);
  state.save("/[Content_Types].xml", manifest);
  return (await state.finish(main, [])).bytes;
}
