import { validateDocxInvocation, type DocxInvocation } from "./invocation.js";
import { InvalidValueError } from "./archive.js";
import { UnsupportedEditError } from "./xml-write.js";
import { closedRecord, SelectionError, type Location, type LocationKind } from "./location-token.js";
import { docxOperationSchemas } from "./operation-schema.js";
import { docxLocationBudgets, type DocumentLocations, type LocationQuery } from "./locations.js";
import { collectDocumentRevisions } from "./revisions.js";
import type { DocumentScope } from "./location-index.js";

const resourceKinds: Readonly<Record<string, LocationKind>> = {
  lists: "paragraph", paragraphs: "paragraph", runs: "run", tables: "table", images: "image",
  headers: "story", footers: "story", comments: "story", text: "paragraph", lorem: "paragraph", shapes: "shape", links: "link", bookmarks: "bookmark", fields: "field", toc: "field", captions: "field"
};

/** Resolve admitted input only; feature editors consume these revision-bound targets. */
export function resolveDocxSelection(document: DocumentLocations, value: DocxInvocation): readonly Location[] {
  closedRecord(value, ["operation", "inputs", "options", "sources"]);
  const invocation = validateDocxInvocation({ operation: value.operation, inputs: value.inputs, options: value.options }, docxLocationBudgets.get(document));
  const { operation, options } = invocation;
  if (operation === "text.replace" && options.scope === "package") return document.list("part");
  const resource = operation.split(".")[0]!;
  const inserting = operation.endsWith(".add") && !operation.startsWith("tables.rows.") && !operation.startsWith("tables.columns.");
  const targetKind = operation === "images.add" ? options.paragraph !== undefined ? "paragraph" : "story"
    : inserting && ["runs", "links", "bookmarks", "comments", "fields", "toc", "captions"].includes(resource) ? "paragraph"
    : inserting && ["paragraphs", "tables", "lists"].includes(resource) ? "story"
    : operation === "text.get" && options.section === undefined ? "story" : resourceKinds[resource];
  const replace = operation === "text.replace";
  if (!targetKind || !replace && (["control", "revision", "shape", "field", "bookmark"].some(key => options[key] !== undefined && !(key === "shape" && ["text", "shapes"].includes(resource)) && !(key === "bookmark" && ["links", "bookmarks"].includes(resource)) && !(key === "field" && ["fields", "toc", "captions"].includes(resource))) || resource !== "links" && options.link !== undefined))
    throw new UnsupportedEditError("This resource selector is not implemented.");
  const mutable = docxOperationSchemas[operation]!.mutates;
  const text = resource === "text" || resource === "lorem";
  const query: LocationQuery = {
    scope: (resource === "headers" || resource === "footers" ? resource : options.scope ?? "body") as DocumentScope,
    ...(options.section !== undefined ? { section: options.section as number } : {}),
    ...(resource === "headers" || resource === "footers" ? { variant: (options.variant ?? "default") as "default" | "first" | "even" } : {})
  };
  let selected: readonly Location[];
  if (typeof options.select === "string") {
    let location = document.resolve<LocationKind>(options.select, resource === "bookmarks" ? inserting ? "paragraph" : "bookmark" : undefined);
    if (text && location.kind === "shape") location = document.shapeStory(location.token);
    const acceptable = operation === "images.add" ? ["story", "cell", "paragraph"]
      : text ? ["story", "paragraph", "run", "table", "cell", ...(replace ? ["link", "control", "annotation", "field", "bookmark"] : [])]
      : inserting && ["paragraphs", "tables", "lists"].includes(resource) ? ["story", "cell", "paragraph"]
      : ["runs.set", "runs.remove"].includes(operation) && location.value.range !== null ? ["run", "paragraph"]
      : resource === "tables" ? ["table", "cell"] : [targetKind];
    if (!text && !["runs.set", "runs.remove", "paragraphs.remove", "runs.add", "paragraphs.add", "tables.add", "bookmarks.add", "comments.add"].includes(operation) && location.value.range !== null) throw new InvalidValueError("Whole resource operations require a resource token, not a text range.");
    if (!acceptable.includes(location.kind)) throw new SelectionError("missing-selection");
    if ((resource === "headers" || resource === "footers") &&
      !document.list("story", { scope: resource }).some(story => story.token === location.token))
      throw new SelectionError("missing-selection");
    if (operation === "tables.set" && options.text !== undefined && location.kind !== "cell")
      throw new InvalidValueError("Scalar table text requires a logical cell selection.");
    selected = [location];
  } else {
    let owner: Location | undefined;
    const stories = options.note !== undefined || options.comment !== undefined;
    if (stories) {
      const scope = options.comment !== undefined ? "comments" : options.scope;
      if (scope !== "comments" && scope !== "footnotes" && scope !== "endnotes")
        throw new InvalidValueError("Note selection requires an explicit footnotes or endnotes scope.");
      owner = document.at("story", (options.comment ?? options.note) as number, { scope });
    }
    for (const kind of ["table", "cell", "paragraph", "run", "image", "shape", "link", "bookmark", "field", "control"] as const) {
      if (options[kind] === undefined || kind === "bookmark" && resource === "links") continue;
      if (kind === "cell") owner = document.cell(owner!.token, options.cell as string);
      else owner = document.at(kind, options[kind] as number, owner ? { owner: owner.token } : query);
    }
    if (replace && options.revision !== undefined) {
      owner = collectDocumentRevisions(document, { ...(owner ? { select: owner.token } : query), revision: options.revision as number }, docxLocationBudgets.get(document)!).items[0]!.location;
    }
    if (text && owner?.kind === "shape") owner = document.shapeStory(owner.token);
    if (owner) {
      if (text || inserting || owner.kind === targetKind || resource === "tables" && owner.kind === "cell") selected = [owner];
      else selected = document.list(targetKind, { owner: owner.token });
    } else selected = document.list(targetKind, query);
  }
  // Text cardinality selects matches after the editor builds its logical text map.
  if (!text) {
    const local = new Map(selected.map(location => [location.token, location]));
    selected = document.select(selected, {
      ...(options.all !== undefined ? { all: options.all as boolean } : {}),
      ...(mutable && options.allowEmpty !== undefined ? { allowEmpty: options.allowEmpty as boolean } : {})
    }, mutable || operation.endsWith(".get") ? "mutation" : "read").map(location => local.get(location.token)!);
  }
  const unlinkSection = (resource === "headers" || resource === "footers") &&
    options.linkToPrevious === false && options.section !== undefined;
  if (!text && mutable && options.shared !== true && !unlinkSection && selected.some(location => document.references(location.token).length > 1))
    throw new SelectionError("ambiguous-selection", selected.map(location => location.token));
  if (resource === "images" && options.shared === true) {
    const expanded = new Map<string, Location>();
    for (const location of selected) for (const occurrence of document.sharedImages(location.token)) expanded.set(occurrence.token, occurrence);
    selected = [...expanded.values()];
  }
  return Object.freeze([...selected]);
}
