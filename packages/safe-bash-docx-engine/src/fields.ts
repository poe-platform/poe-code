import { archiveSettings, type ArchiveContext } from "./archive.js";
import { DocxUsageError } from "./argument-json.js";
import { validateDocxInvocation, type DocxInvocation } from "./invocation.js";
import { xmlValue } from "./create-content.js";
import { dialectForNamespace } from "./dialect.js";
import { parseFields, type ParsedField } from "./field-parser.js";
import { fieldCheckbox } from "./field-checkbox.js";
import { editFieldInstruction } from "./field-instruction.js";
import { addDocumentFields } from "./field-creation.js";
import { addressKey, LocationIndex, type DocumentScope } from "./location-index.js";
import { closedRecord, encodeGeneratedLocation as encodeLocation, type Location } from "./location-token.js";
import { openDocumentLocations } from "./locations.js";
import type { DocxOperationArguments } from "./operation-types.js";
import type { XmlElement } from "./package-xml.js";
import { DocumentPackage } from "./package.js";
import { assertDocumentEditable, publishDocumentArchive, type PublicationContext, type PublicationInput } from "./publication.js";
import { paragraphTextRun } from "./paragraph-content.js";
import { resolveDocxSelection } from "./simple-selection.js";
import { textMarkup } from "./text-replace.js";
import { DocumentXmlEditor, UnsupportedEditError } from "./xml-write.js";
import { SemanticValidationError } from "./validation.js";
import { assertLegacyTextFieldEditable } from "./field-form-text.js";

export interface FieldListData {
  readonly items: readonly { readonly location: Location<"field">; readonly form: "simple" | "complex"; readonly kind: string; readonly instruction: string; readonly result: string; readonly update: boolean; readonly locked: boolean; readonly checked?: boolean; readonly nested: readonly Location<"field">[] }[];
}
export type FieldEditOperation = "fields.add" | "fields.set" | "toc.add" | "toc.set" | "captions.add" | "captions.set";
export type FieldEditRequest = { [K in FieldEditOperation]: { readonly operation: K; readonly options: DocxOperationArguments<K>; readonly input?: PublicationInput } }[FieldEditOperation];
export interface FieldEditData {
  readonly changed: boolean;
  readonly changes: readonly { readonly kind: "replace" | "insert"; readonly before: Location; readonly after: Location }[];
  readonly output: { readonly path: string | null; readonly bytes: number; readonly sha256: string } | null;
  readonly dryRun: boolean;
}

async function openFields(input: Uint8Array, invocation: DocxInvocation, context: ArchiveContext) {
  const document = await openDocumentLocations(input, context).catch((error: unknown) => {
    if (error instanceof SemanticValidationError && error.diagnostics.every(diagnostic => diagnostic.code === "field-instruction"))
      throw new UnsupportedEditError("Malformed field boundaries or instruction text.");
    throw error;
  });
  const selected = resolveDocxSelection(document, invocation);
  const settings = archiveSettings(context), archive = document.snapshot();
  const graph = new DocumentPackage(archive, settings.limits, settings.budget);
  settings.budget.check("matches", selected.length);
  const editors = new Map<string, DocumentXmlEditor>();
  const parsed = new Map<string, { field: ParsedField; editor: DocumentXmlEditor }>();
  const all = document.list("field", { scope: "all-stories" });
  const byAddress = new Map(all.map(l => [addressKey(l.value), l]));
  const storyIds = new Set(selected.map(l => l.value.story));
  const stories = selected.length ? document.list("story", { scope: "all-stories" }).filter(story => storyIds.has(story.value.story)) : document.list("story", { scope: (invocation.options.scope ?? "body") as DocumentScope });
  for (const story of stories) {
    await settings.budget.checkpoint();
    const source = graph.getPart(story.value.part), part = source.name;
    let editor = editors.get(part);
    if (!editor) { editor = new DocumentXmlEditor(source.bytes, {}, undefined, settings.budget); editors.set(part, editor); }
    let node = editor.root;
    for (const i of story.value.path) node = node.children[i]!;
    for (const field of parseFields(node, story.value.path, settings.budget, editor.compatibility.content)) {
      const location = byAddress.get(addressKey({ ...story.value, path: field.path }));
      if (location) parsed.set(location.token, { field, editor });
    }
  }
  const items = selected.map(location => {
    const record = parsed.get(location.token);
    if (!record) throw new UnsupportedEditError("The selected field has no supported story boundary.");
    return { location: location as Location<"field">, ...record };
  });
  return { archive, graph, editors, items, all, main: graph.getPart(document.list("story", { scope: "body" })[0]!.value.part).name };
}

// Scan the admitted element's opening token, preserving quoted instruction bytes.
function opening(editor: DocumentXmlEditor, node: XmlElement): string {
  const source = editor.sourceXml(node);
  let quote = "";
  for (let i = 1; i < source.length; i++) {
    const char = source[i]!;
    if (quote) { if (char === quote) quote = ""; }
    else if (char === '"' || char === "'") quote = char;
    else if (char === ">") return source.slice(0, source[i - 1] === "/" ? i - 1 : i);
  }
  throw new UnsupportedEditError("Field XML opening token is unavailable.");
}

/** Read stored instructions and cached values only; never evaluate a field. */
export async function inspectDocumentFields(input: Uint8Array, options: DocxOperationArguments<"fields.list">, context: ArchiveContext): Promise<FieldListData> {
  const settings = archiveSettings(context);
  const invocation = validateDocxInvocation({ operation: "fields.list", inputs: ["document"], options }, settings.budget);
  const budget = settings.budget.lower(Object.fromEntries((options.limit ?? []).map(i => [i.name, i.value])));
  const { items, all } = await openFields(input, invocation, { ...settings, budget });
  const data: FieldListData = { items: items.map(({ location, field }) => ({ location, form: field.form, kind: field.kind, instruction: field.instruction, result: field.result, update: field.update, locked: field.locked, ...(field.kind === "FORMCHECKBOX" ? { checked: fieldCheckbox(field).checked } : {}),
    nested: field.nested.flatMap(f => all.filter(l => l.value.story === location.value.story && JSON.stringify(l.value.path) === JSON.stringify(f.path))) })) };
  budget.check("serializedOutput", new TextEncoder().encode(JSON.stringify({ version: 1, operation: "fields.list", ok: true, data, affected: 0, locations: data.items.map(i => i.location), warnings: [], errors: [] }) + "\n").length);
  return data;
}

/** Create or edit inert structures, keeping instruction edits separate from cached text. */
export async function editDocumentFields(input: Uint8Array, request: FieldEditRequest, context: PublicationContext): Promise<FieldEditData> {
  closedRecord(request, ["operation", "options", "input"]);
  if (!["fields.add", "fields.set", "toc.add", "toc.set", "captions.add", "captions.set"].includes(request.operation)) throw new DocxUsageError("Expected a field editing operation.");
  const settings = archiveSettings(context);
  const invocation = validateDocxInvocation({ operation: request.operation, inputs: [request.input?.path ?? "document"], options: request.options }, settings.budget);
  if (request.operation.endsWith(".add")) return addDocumentFields(input, request, invocation, context);
  const options = { ...request.options, ...("text" in request.options ? { result: request.options.text } : {}) } as DocxOperationArguments<"fields.set">;
  const budget = settings.budget.lower(Object.fromEntries((options.limit ?? []).map(i => [i.name, i.value])));
  const { archive, graph, editors, items, all, main } = await openFields(input, invocation, { ...settings, budget });
  assertDocumentEditable(archive, { ...settings, budget });
  const checkboxes = new Map<ParsedField, ReturnType<typeof fieldCheckbox>>();
  for (const { field } of items) {
    if (options.checked !== undefined) {
      if (field.kind !== "FORMCHECKBOX" || field.unsafe || field.unsupported || field.locked) throw new UnsupportedEditError("Checked edits require an enabled, unlocked legacy checkbox field.");
      const checkbox = fieldCheckbox(field);
      if (!checkbox.enabled) throw new UnsupportedEditError("Disabled legacy checkbox fields cannot be filled.");
      checkboxes.set(field, checkbox);
      continue;
    }
    if (field.kind === "FORMTEXT") assertLegacyTextFieldEditable(field, options, budget);
    else if (field.formData) throw new UnsupportedEditError("Form definitions cannot be edited as ordinary field caches.");
    if (field.unsafe || options.result !== undefined && field.unsupported)
      throw new UnsupportedEditError("Selected field result cannot be edited while preserving its structure.");
    if (request.operation === "toc.set" && field.kind !== "TOC" || request.operation === "captions.set" && field.kind !== "SEQ") throw new UnsupportedEditError("Selected field has the wrong kind.");
    if (options.result !== undefined && [...options.result].some(c => "\t\r\n".includes(c)) && field.text.some(node => node.localName === "t" && node.content.some(part => part.kind !== "text" && part.kind !== "cdata")))
      throw new UnsupportedEditError("Structural field text conversion cannot discard embedded XML content.");
  }
  const instructions = new Map<ParsedField, string>();
  for (const { field } of items) if (options.kind !== undefined || options.target !== undefined || options.levels !== undefined) {
    if (field.instructionNested) throw new UnsupportedEditError("Nested instruction edits are unsupported.");
    instructions.set(field, editFieldInstruction(field.instruction, options));
  }
  const changed = items.filter(({ field }) => options.checked !== undefined && (!checkboxes.get(field)!.checkedNode || options.checked !== checkboxes.get(field)!.checked) || options.result !== undefined && options.result !== field.result || options.update !== undefined && options.update !== field.update || instructions.has(field) && instructions.get(field) !== field.instruction);
  for (const { field, editor } of changed) {
    await budget.checkpoint();
    const checkbox = checkboxes.get(field);
    if (checkbox) {
      if (checkbox.checkedNode) editor.setQualifiedAttribute(checkbox.checkedNode, { namespace: checkbox.box.namespace, localName: "val" }, String(options.checked));
      else editor.insertChildren(checkbox.box, `<w:checked xmlns:w="${checkbox.box.namespace}" w:val="${options.checked}"/>`);
    }
    const instruction = instructions.get(field);
    if (instruction !== undefined && instruction !== field.instruction) {
      if (field.form === "simple") editor.setAttribute(field.node, { namespace: field.node.namespace, localName: "instr" }, instruction);
      else field.instructions.forEach((node, i) => {
        const parts = node.content.filter(part => part.kind === "text" || part.kind === "cdata");
        if (!parts.length) editor.insertChildren(node, xmlValue(i === 0 ? instruction : ""));
        else parts.forEach((part, j) => editor.setText(part, i === 0 && j === 0 ? instruction : ""));
      });
    }
    if (options.result !== undefined && options.result !== field.result) {
      if (!field.text.length) {
        if (field.form === "simple") editor.insertChildren(field.node, paragraphTextRun(field.node.namespace, options.result));
        else if (field.separator) editor.replaceElement(field.separator, editor.sourceXml(field.separator) + textMarkup(field.node, options.result));
        else {
          let end = editor.root;
          for (const i of field.endPath!) end = end.children[i]!;
          editor.replaceElement(end, `<w:fldChar xmlns:w="${end.namespace}" w:fldCharType="separate"/>` + textMarkup(end, options.result) + editor.sourceXml(end));
        }
      }
      field.text.forEach((node, i) => {
        const value = i === 0 ? options.result! : "";
        if (node.localName !== "t") {
          // Native controls carry no displayed inner text; keep their lexical
          // whitespace, comments and processing instructions beside the cache.
          // Keep an empty cache anchor when clearing a leading control so the
          // next update cannot consume an authored empty node in a later run.
          const markup = i === 0 && value === "" ? `<w:t xmlns:w="${node.namespace}"/>` : textMarkup(node, value);
          editor.replaceElement(node, markup + (node.content.length ? editor.sourceXml(node, new Map(), true) : ""));
          return;
        }
        // Structural replacements create nonempty text segments after controls.
        // Remove those plain segments before clearing them into persistent empty
        // nodes; retain authored empties, metadata and every enclosing run.
        if (i > 0 && field.text[i - 1]!.localName !== "t" && node.text.length > 0 &&
          node.attributes.every(a => a.namespace === "http://www.w3.org/2000/xmlns/" || a.namespace === "http://www.w3.org/XML/1998/namespace" && a.localName === "space") &&
          node.content.every(part => part.kind === "text" || part.kind === "cdata")) {
          editor.replaceElement(node, "");
          return;
        }
        if ([...value].some(c => "\t\r\n".includes(c))) { editor.replaceElement(node, textMarkup(node, value)); return; }
        const space = node.attributes.find(a => a.namespace === "http://www.w3.org/XML/1998/namespace" && a.localName === "space");
        if (value.trim() !== value && space && space.value !== "preserve") editor.setAttribute(node, "xml:space", "preserve");
        const content = node.content.filter(n => n.kind === "text" || n.kind === "cdata");
        if (!content.length) editor.insertChildren(node, xmlValue(value));
        else content.forEach((part, j) => editor.setText(part, j === 0 ? value : ""));
      });
    }
  }
  const staged = { ...archive, members: archive.members.map(member => ({ ...member, bytes: editors.get(member.name)?.serialize() ?? member.bytes })) };
  const mainEditor = editors.get(main) ?? new DocumentXmlEditor(staged.members.find(m => m.name === main)!.bytes, {}, undefined, budget);
  const index = new LocationIndex(staged, settings.limits, main, dialectForNamespace(mainEditor.root.namespace)!, budget);
  const entries = index.entries.filter(e => e.kind === "field");
  const resulting = new Map(items.map(item => {
    const story = item.location.value.story;
    const ordinal = all.filter(l => l.value.story === story).findIndex(l => l.token === item.location.token);
    budget.charge("work", all.length + entries.length);
    const entry = entries.filter(e => e.story === story)[ordinal];
    if (!entry) throw new UnsupportedEditError("Cannot resolve the resulting field location.");
    return [item.location.token, entry];
  }));
  for (const [part, editor] of editors) {
    let current = new DocumentXmlEditor(editor.serialize(), {}, undefined, budget);
    for (const item of changed.filter(item => graph.getPart(item.location.value.part).name === part)) {
      if (options.result !== undefined && options.result !== item.field.result && options.result.trim() !== options.result) {
        const story = index.entries.find(e => e.kind === "story" && e.story === item.location.value.story)!;
        let owner = current.root;
        for (const i of story.path) owner = owner.children[i]!;
        const field = parseFields(owner, story.path, budget, current.compatibility.content).find(f => JSON.stringify(f.path) === JSON.stringify(resulting.get(item.location.token)!.path))!;
        const text = field.text[0];
        if (text?.localName === "t" && !text.attributes.some(a => a.namespace === "http://www.w3.org/XML/1998/namespace" && a.localName === "space")) {
          current.replaceElement(text, opening(current, text) + ` xml:space="preserve">` + current.sourceXml(text, new Map(), true) + `</${text.name}>`);
          current = new DocumentXmlEditor(current.serialize(), {}, undefined, budget);
        }
      }
      if (options.update === undefined || options.update === item.field.update) continue;
      let node: XmlElement = current.root;
      for (const i of resulting.get(item.location.token)!.path) node = node.children[i]!;
      const value = options.update ? "true" : "false";
      current.setQualifiedAttribute(node, { namespace: node.namespace, localName: "dirty" }, value);
      current = new DocumentXmlEditor(current.serialize(), {}, undefined, budget);
    }
    editors.set(part, current);
  }
  const changes: FieldEditData["changes"] = changed.map(({ location }) => {
    const entry = resulting.get(location.token)!;
    const value = { ...location.value, path: entry.path, generation: 1 };
    return { kind: "replace", before: location, after: { ...location, positions: { ...entry.positions, field: location.positions.field! }, value, token: encodeLocation(value) } };
  });
  const publication = { ...(request.input ? { input: request.input } : {}), ...(options.output === undefined ? {} : { output: options.output }), ...(options.inPlace === undefined ? {} : { inPlace: options.inPlace }), ...(options.force === undefined ? {} : { force: options.force }), ...(options.dryRun === undefined ? {} : { dryRun: options.dryRun }), ...(options.json === undefined ? {} : { json: options.json }) };
  const prospective = { changed: changes.length > 0, changes, dryRun: options.dryRun ?? false, output: options.dryRun ? null : { path: options.inPlace ? request.input?.path ?? null : options.output === "-" ? null : options.output ?? null, bytes: Math.min(settings.limits.maxArchiveBytes, Number.MAX_SAFE_INTEGER), sha256: "0".repeat(64) } };
  budget.check("serializedOutput", new TextEncoder().encode(JSON.stringify({ version: 1, operation: request.operation, ok: true, data: prospective, affected: changes.length, locations: changes.map(c => c.after), warnings: [], errors: [] }) + "\n").length);
  const result = await publishDocumentArchive({ ...archive, members: archive.members.map(member => ({ ...member, bytes: editors.get(member.name)?.serialize() ?? member.bytes })) }, publication, { ...context, budget });
  return { changed: changes.length > 0, changes, dryRun: options.dryRun ?? false, output: result.published.length ? { path: result.published[0]!.path, bytes: result.published[0]!.bytes, sha256: result.archiveSha256! } : null };
}
