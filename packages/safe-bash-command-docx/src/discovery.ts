import { record } from "safe-bash-docx-engine/invocation";
import { packUriBatchActions } from "safe-bash-docx-engine/pack-uri-batch-operations";
import { inspectDocument } from "safe-bash-docx-engine/inspection";
import type { ArchiveLimits } from "safe-bash-docx-engine/archive";
import type { FuseFileSystem } from "@poe-code/safe-fs/core";
import { documentBatchOperations } from "safe-bash-docx-engine/batch-operations";
import { documentBatchResultSchema } from "safe-bash-docx-engine/batch-result-schema";
import { packageViewBatchActions } from "safe-bash-docx-engine/package-view-batch-operations";
import { styleModelBatchOperations as styleOperations } from "safe-bash-docx-engine/style-model-batch-operations";
import { structureModelBatchActions } from "safe-bash-docx-engine/structure-model-batch-operations";
const styleModelBatchOperations = [...styleOperations, ...structureModelBatchActions.keys()];
import { imageBatchActions } from "safe-bash-docx-engine/image-batch-operations";
import { styleModelOperationResultSchema } from "safe-bash-docx-engine/style-model-result-schema";
import metadata from "../package.json" with { type: "json" };
import { escapeTerminalText } from "@poe-code/terminal-text";
import { documentValidationProfile } from "safe-bash-docx-engine/validation";
import { DocumentBudget } from "safe-bash-docx-engine/budget";
import { measurePackageResourceSerialization } from "safe-bash-docx-engine/ancillary-resources";
import { docxInvocationBudgets, validateDocxInvocation, type DocxInvocation } from "./command.js";
import { docxCommonOptions, docxOperationSchemas, splitDocxType, type DocxOperationSchema } from "safe-bash-docx-engine/operation-schema";
import { docxValueSchema, getDocxOperationSchema, type DocxJsonSchema } from "safe-bash-docx-engine/operation-json-schema";
import { archivePackingContract, archiveExtractionContract, discoveryFailureSchema, objectOperationContracts, equationOperationContracts, diagramOperationContracts, chartOperationContracts, shapeOperationContracts, imageLayoutOperationContracts, imageOperationContracts, inspectionOperationMetadata, propertyOperationContracts, rasterInsertionOperationContracts, rasterReplacementOperationContracts } from "safe-bash-docx-engine/discovery-result-schema";

export interface DocxHelpData {
  readonly name: "docx";
  readonly paths: readonly { readonly path: readonly string[]; readonly usage: string; readonly description: string; readonly operationIds: readonly string[] }[];
}
export interface DocxSchemaData {
  readonly schemaVersion: 1;
  readonly validationProfiles: readonly (typeof documentValidationProfile)[];
  readonly operations: readonly { readonly id: string; readonly path: readonly string[]; readonly input: DocxJsonSchema;
    readonly result: DocxJsonSchema; readonly featureIds: readonly string[]; readonly support: "read" | "edit" | "reject" }[];
}
export interface DocxCapabilitiesData {
  readonly input: null | { readonly signed: boolean; readonly protected: boolean; readonly unsupportedNamespaces: readonly string[]; readonly unsupportedOperations: readonly string[] };
  readonly features: readonly { readonly id: string; readonly operationIds: readonly string[]; readonly level: "read" | "edit" | "preserve" | "reject"; readonly subsets: readonly { readonly name: string; readonly level: "read" | "edit" | "preserve" | "reject"; readonly reason: string }[]; readonly detected: boolean | null }[];
  readonly host: { readonly read: boolean; readonly atomicReplace: boolean; readonly transactions: boolean; readonly binaryStdout: true };
  readonly limits: readonly { readonly name: string; readonly ceiling: number }[];
  readonly validationProfiles: readonly (typeof documentValidationProfile)[];
}
export interface DocxVersionData { readonly name: "docx"; readonly version: string; readonly schemaVersion: 1 }
export interface DocxDiscovery {
  readonly data: DocxHelpData | DocxSchemaData | DocxCapabilitiesData | DocxVersionData;
  readonly human: string;
}

function operationSupport(id: string, declaration: DocxOperationSchema): "edit" | "read" | "reject" {
  const supported = imageBatchActions.has(id) || styleModelBatchOperations.includes(id) || id === "batch" ||
    objectOperationContracts[id] || equationOperationContracts[id] || diagramOperationContracts[id] || chartOperationContracts[id] ||
    shapeOperationContracts[id] || inspectionOperationMetadata[id] || imageOperationContracts[id] || rasterInsertionOperationContracts[id] ||
    rasterReplacementOperationContracts[id] || imageLayoutOperationContracts[id] || propertyOperationContracts[id] || declaration.discovery || id === "extract" || id === "pack";
  return supported ? declaration.mutates ? "edit" : "read" : "reject";
}

function commandPath(id: string, declaration: DocxOperationSchema): string[] {
  return declaration.transport === "typed-batch" ? ["batch"] : id.split(".");
}
function usage(id: string, declaration: DocxOperationSchema): string {
  const path = commandPath(id, declaration).join(" ");
  const input = declaration.transport === "typed-batch" ? " INPUT" :
    declaration.profile === "discovery" && Object.hasOwn(declaration.fields, "operation") ? " [COMMAND PATH]" :
    declaration.inputArity === "0|1" ? " [INPUT]" : declaration.inputArity === 2 ? " LEFT RIGHT" : declaration.inputArity === 1 ? id === "pack" ? " INVENTORY" : " INPUT" : "";
  return `docx ${path}${input} [OPTIONS]`;
}
function description(id: string, declaration: DocxOperationSchema): string {
  if (id === "batch") return "Execute admitted ordered utility operations against staged document state with one publication; retain the separate style, font, paragraph-format, tab, bounded XML, package/part/resource, immutable Image, immutable package URI and live table/section/review batch subsets. Other model operations remain unsupported.";
  if (packUriBatchActions.has(id)) return "Read a checked immutable package URI value through invocation-local batch handles without document mutation authority.";
  if (imageBatchActions.has(id)) return "Read an immutable Image value through invocation-local batch handles without document mutation authority.";
  if (id.startsWith("model.XmlElementView.")) return "Bounded live XML traversal and structured mutation with shared owner budgets and guarded publication.";
  if (id === "model.parts.numbering.NumberingPart.new.call" || id === "model.parts.document.DocumentPart.numbering_part.get") return "Create and attach an empty numbering part to the admitted document owner, or reuse its valid existing part unchanged. Returns a live NumberingPart handle; all graph changes stage together under shared budgets and publication rules.";
  if (packageViewBatchActions.has(id)) return "Live package, part and resource views with owned values, inert external targets and validated graph edits.";
  if (structureModelBatchActions.has(id)) return "Implemented live table, section and review operation with checked document-owned receivers and typed values.";
  if (styleModelBatchOperations.includes(id)) return "Implemented style model operation with checked document-owned receivers and typed values.";
  return (id === "pack" ? archivePackingContract.description : id === "extract" ? archiveExtractionContract.description : undefined) ?? objectOperationContracts[id]?.description ?? equationOperationContracts[id]?.description ?? diagramOperationContracts[id]?.description ?? chartOperationContracts[id]?.description ?? shapeOperationContracts[id]?.description ?? inspectionOperationMetadata[id]?.description ?? imageOperationContracts[id]?.description ?? rasterInsertionOperationContracts[id]?.description ?? imageLayoutOperationContracts[id]?.description ?? rasterReplacementOperationContracts[id]?.description ?? propertyOperationContracts[id]?.description ?? declaration.discovery?.description ?? "Declared contract; document operation not implemented by this engine.";
}
function details(id: string, declaration: DocxOperationSchema, budget: DocumentBudget): string {
  const lines = [usage(id, declaration), "", description(id, declaration), "",
    `Support for this operation: ${operationSupport(id, declaration)}.`,
    "Support: edit changes only the admitted subset; read returns snapshots; preserve retains unedited bytes; reject provides no execution support.",
    "Limits: resources are unlimited unless explicitly set with --limit NAME=VALUE; duplicate names reject. Capabilities lists effective limits.",
    "Output: reads use stdout; --json emits one version 1 result. Diagnostics use stderr; package --output - is pure binary and conflicts with --json except dry-run.",
    "Mutations require --output or --in-place unless --dry-run. Existing outputs require --force; aliases of input require --in-place. Dry-run publishes nothing.",
    "Exit: 0 success; 1 document/edit/selection failure; 2 usage; 3 I/O/publication; 4 limit; 130 cancellation. Diff uses 0 equal, 1 different, 2 failed, 130 cancellation."];
  if (id === "diff") lines.push("", "Scope defaults to package for --mode parts (default) or xml, and body for text/structure. Explicit story scopes: headers, footers, footnotes, endnotes, comments, text-boxes or all-stories.", "Text compares final logical text. Structure retains stored story XML, collapses plain run/text wrappers, and compares referenced image bytes.", "Results are bounded part-level changes. Exit: 0 equal; 1 different; 2 trouble; 130 cancellation. Only one input may use stdin (-).");
  if (id === "batch") lines.push("", `Admitted ordered utility IDs: ${documentBatchOperations.join(", ")}.`, "Use version 1 and an ordered operations array. Optional stable IDs start with an ASCII letter and contain letters, digits, underscores or hyphens, up to 64 characters; omitted IDs use step1, step2 and so on.", "Whole-array syntax is checked before edits. Later semantic selections use staged state; a later failure discards the unpublished result. Publication and limits belong to the outer batch.", "Utility arrays and typed style/XML/package/resource/Image/package URI/table/section/review subsets use their respective executors; unsupported combinations reject.");
  if (id === "template.apply") lines.push("", "Tags explicitly declare bindings; exact {{tag}} placeholders inside tagged text controls use the same literal fill rules.", "Ordinary brace text outside tagged controls is preserved. No expressions, callbacks or arbitrary code.", "Records have values: [{binding, value}]. Scalars use the control's declared type; native repeat tags require record arrays.", "Top-level arrays require one repeat across all stories and no singleton bindings. Repeat depth (templateRepeatDepth) and records per region (templateRepeatItems) are unlimited unless explicitly configured with --limit.", "Empty repeats retain one cleared reusable item. All schema, lock, boundary, budget and reference checks precede one publication.", "Tagged controls in all stories are filled, including headers, footers, notes, comments and text boxes. Bound controls and affected unsupported structures reject.");
  if (id === "images.set") lines.push("",
    "Edit one existing native inline or anchor picture; --all selects distinct physical drawings atomically.",
    "Size uses the stored unrotated extent ratio; explicit contain/cover/stretch requires both physical dimensions.",
    "Axis frames, offsets, alignments, distances and wrapping require an admitted anchor; inline conversion is unsupported.",
    "Tight/through wrapping requires an explicit native polygon or an admitted retained polygon; no outline is inferred.",
    "Media bytes, relationships and coherent alternate associations remain exact; ambiguous representations reject before publication.",
    "Use schema for the admitted utility batch operations and typed model routes.");
  if (id === "images.replace") lines.push("",
    "Select one embedded raster occurrence or coherent SVG/raster pair by its location or owner-relative index.",
    "Occurrence replacement clones and rebinds its resource; --shared replaces all physical owners of the resolved resource.",
    "Preserve existing extents and crop unless resizing; explicit fit requires both physical dimensions.",
    "Replacement paths require an explicit stream capability. Linked, incomplete and ambiguous alternate carriers refuse before acquisition.",
    "SVG replacement requires a supplied PNG, JPEG, GIF, BMP or TIFF fallback; both resources are replaced together. A raster source with fallback rejects.",
    "Only explicit CLI file/fallback dashes consume stdin. SDK VFS paths stay literal. Use schema for utility batch operations and typed model routes.");
  if (id === "images.add") lines.push("",
    "Select a whole paragraph, admitted block container, or the unique body.",
    "Header/footer and note containers require an explicit owner.",
    "There is no all, run, caret or range insertion.",
    "Use explicit physical units: emu, in, cm, mm or pt. Pixels are not accepted.",
    "Omitted dimensions use native DPI independently per axis, with 72 DPI fallback.",
    "One dimension preserves native aspect ratio; two dimensions use contain/cover/stretch.",
    "Decorative defaults false; true conflicts with nonempty alt text.",
    "Known PNG/JPEG/GIF/BMP/TIFF source suffixes must match the actual bytes.",
    "Static safe SVG requires a supplied validated PNG, JPEG, GIF, BMP or TIFF fallback; sizes and native DPI come from that fallback.",
    "SVG and fallback paths require an explicit stream capability; only explicit CLI file/fallback dashes consume stdin.",
    "SVG admits bounded static XML with local references only. No scripts, external references, fetching or rasterize step; no rendering parity is claimed.",
    "Both original resources are retained exactly as one inline or floating occurrence. A raster source with supplied fallback rejects.",
    "Floating placement starts at zero offsets relative to column and paragraph, with square wrapping. Use images set to adjust its anchor.");
  if (["images.add", "images.set", "images.replace"].includes(id)) lines.push("Live inline picture sizing and collection lookup are available through declared typed model routes.");
  if (id === "pack") lines.push("", "INVENTORY is a version 1 JSON path or stdin (-); no directory scan.",
    "Records require sorted canonical part names, VFS paths, content types, byte lengths and SHA-256 hashes.",
    "File inventories grant their directory; stdin records require explicit absolute VFS paths.",
    "Full extraction manifests are accepted; media-only manifests reject. Update both length and hash after editing.",
    "Symlinks, aliases, unsupported kinds, missing graph targets and output inside the input tree reject.",
    "Retain exact payloads, kind and dialect. Output uses stored sorted entries, fixed 1980 timestamps and no comment.",
    "One shared staged publication; --force never bypasses validation. --dry-run performs no writes.",
    "Live package views are available through the declared typed model routes. Packing requires its own publication and cannot be nested in a batch.");
  if (id === "extract") lines.push("",
    "Use --output-dir DIR and --allow-partial-output. The parent directory must already exist.",
    "--selection all (default) retains all files and empty directories; media-only selects word/media/.",
    "Default payload bytes stay exact. --pretty formats XML and relationships while retaining mixed text.",
    "The entire namespace is validated, including excluded members, links and case/Unicode/path aliases.",
    "Requires atomic conditional directory/file publication; read-only or unsupported VFS targets reject.",
    "Preexisting trees always reject, including with --force. No user directory is recursively removed.",
    "I/O or cancellation can leave partial new output; JSON and typed failures retain the publication receipt.",
    "Live package views are available through the declared typed model routes. Extraction is a separate multiple-output operation.");
  if (id === "lorem.set") lines.push("", "Provide --seed INTEGER and --paragraph N, a text/owner token, or explicit --all inside --scope (default body).", "Words default to maximal nonempty whitespace-delimited selected logical spans per paragraph; --words overrides the count.", "Seed maps modulo 2^32; amber birch cedar delta elm fern grove heath repeat from (seed + i) modulo 8, restarting per paragraph.", "Generated text uses spaces. Retain tabs, breaks and nontext controls; distribute generated characters into existing text leaves by their original selected lengths, with the remainder in the last leaf.", "A computed zero makes no change. Explicit words can fill an admitted empty whole paragraph. Hidden-format runs follow logical text extraction, without style resolution or rendering.", "This is not anonymization: metadata, images, instructions, inactive markup and unselected text remain unchanged.", "Affected protection, opaque review, grouped shapes and shared stories reject. Generic utility batch execution and live text owners remain pending.");
  if (id.startsWith("signatures.")) lines.push("", "Signatures are package-global; story selectors are inapplicable.", "Inventory does not verify cryptographic validity. Other mutations reject signed input.", "signatures remove is explicit consent to strip the complete signature graph; inspect its exact removal report before any subsequent edit.", "No signature regeneration or generic utility batch execution is supported.");
  if (id === "sanitize") lines.push("",
    "Use --remove properties,comments,revisions,links,objects; choose only needed categories.",
    "Order: properties, comments, revisions, links, objects. No implicit scrub-all.",
    "Revisions require --revision-policy accept|reject; policy without revisions is invalid.",
    "Actions:",
    "  properties: remove supported writable scalars; cached or opaque metadata remains.",
    "  comments: remove supported bodies and markers; unsafe thread metadata rejects.",
    "  revisions: accept/reject supported decisions; nested, move or structural review rejects.",
    "  links: unwrap external hyperlinks preserving labels; internal anchors remain.",
    "  objects: remove direct inert carriers without previews and unused bindings/leaf targets.",
    "Shared targets, outgoing embedded graphs and other external binding roles remain.",
    "Preflight all actions, edit staged bytes, validate, then publish once.",
    "Inspect actions, record IDs, removed parts/relationships, retained categories and gaps.",
    "No comprehensive privacy or recoverability removal is provided.",
    "Signed/protected inputs reject. Generic utility batches and live models remain pending.");
  if (id === "settings.list") lines.push("", "Settings are package-global; story selectors are inapplicable.", "Unknown settings remain opaque; protection credentials are omitted.", "Raw xml set may change only boolean field-update intent in settings.", "No typed settings setter, rights bypass or font installation is supported.");
  if (declaration.transport === "typed-batch") {
    lines.push("", `Batch operation: ${id}`, `Receiver: ${declaration.receiver ?? "none"}`, "Arguments:");
    for (const [key, field] of Object.entries(declaration.batchFields ?? {})) lines.push(`  ${key}: ${field.type}${field.required ? " (required)" : ""}`);
  } else {
    lines.push("", "Options:");
    const fields = { ...Object.fromEntries(declaration.commonOptions.map(key => [key, docxCommonOptions[key]!])), ...declaration.fields };
    for (const [key, field] of Object.entries(fields)) {
      if (id.startsWith("tables.") && id !== "tables.add" &&
        (["paragraph", "run", "image", "link", "control", "revision", "shape", "field", "bookmark"].includes(key) ||
          id.split(".").length === 3 && (key === "cell" || key === "all"))) continue;
      if (["lists.add", "lists.set", "tables.add"].includes(id) && (["run", "image", "link", "control", "revision", "shape", "field", "bookmark"].includes(key) || ["lists.add", "tables.add"].includes(id) && key === "all")) continue;
      const flag = [...key].map(c => c >= "A" && c <= "Z" ? "-" + c.toLowerCase() : c).join("");
      const variants = splitDocxType(field.type);
      const hasEnum = variants.some(type => type.startsWith("WD_") || type.startsWith("MSO_"));
      const values = (key === "trackChanges" || key === "shared") ? "switch (no value)" : hasEnum ? variants.flatMap(type => type === "boolean" ? ["true", "false"] :
        (docxValueSchema(type).properties?.name?.enum ?? [type])
          .filter(value => value !== "INHERITED" || !variants.includes("null"))).join(" | ") : field.type;
      lines.push(`  --${flag}${key === "output" ? ", -o" : ""}  ${values}${field.required ? " (required)" : ""}`);
    }
    lines.push("  --help, -h  Show help without acquiring input.");
    if (Object.hasOwn(fields, "occurrence") && Object.hasOwn(fields, "first")) lines.push("", "Choose exactly one: --first | --all | --occurrence NUMBER.");
    if (Object.hasOwn(fields, "output") && Object.hasOwn(fields, "inPlace")) lines.push("", "Publication: --output PATH | --in-place | --dry-run.");
    if (id.startsWith("objects.")) lines.push("", "Without selectors object inventory is package-global; explicit selectors narrow stored physical occurrences.");
    if (id !== "diff" && !id.startsWith("objects.") && Object.hasOwn(fields, "scope")) lines.push("", id.startsWith("notes.") && id !== "notes.add" ? id === "notes.list" ? "Scope defaults to both footnotes and endnotes; --kind or --scope narrows it." : "Selection defaults to footnotes; --kind or --scope selects the note kind." : `Scope defaults to ${id.startsWith("comments.") && id !== "comments.add" ? "comments" : id.startsWith("headers.") ? "headers" : id.startsWith("footers.") ? "footers" : "body"}; positions are one-based within their owner.`);
    if (Object.hasOwn(fields, "select")) lines.push(["section", "paragraph", "run", "table", "cell", "image", "comment", "note", "link", "control", "revision", "shape", "field", "bookmark"].some(key => Object.hasOwn(fields, key)) ? "Use either --select TOKEN or simple selectors; do not combine them." : "Selection: --select TOKEN.");
    if (Object.hasOwn(fields, "select")) lines.push("Fingerprinted tokens reject when stale; simple selectors resolve against this input. Missing destructive selection rejects; empty mutation matches require --allow-empty.");
    if (Object.hasOwn(fields, "scope")) lines.push("Scopes: body, headers, footers, footnotes, endnotes, comments, text-boxes, all-stories, subject to the operation-specific subset above. Unknown or inapplicable scopes reject; all-selection stays inside the chosen scope.");
    if (["paragraphs.remove", "runs.remove", "tables.remove"].includes(id)) lines.push("",
      "Use explicit whole-resource selectors or scoped --all. Cross-paragraph, story and cell ranges reject.",
      ...(id === "tables.remove" ? ["Tables containing section breaks reject."] : [
        "Scalar ranges require fingerprinted endpoints and --markers exclude|include.",
        "Exclude retains proof/rendered markers; include removes them at and between both endpoints.",
        "Whole structures reject --markers. Empty ranges require --allow-empty and do not change content."]),
      "Surviving text properties, section breaks and required empty paragraphs remain.",
      "Affected bookmarks, comments, permissions, notes, fields, revisions, graphics and opaque content reject.",
      "All relationships and resources remain retained. Utility batches and live content models remain pending.");
    if (id === "text.replace") lines.push("",
      "--track-changes is a bare switch (no value). It requires explicit --author and --timestamp; an empty author is allowed.",
      "Ordinary replacement rejects author/time. Deleted text retains its formatting; insertion inherits the first match with explicit bold/italic overrides.",
      "Tracking preserves original/final/all text. Affected existing review, field/control and compound boundaries reject.",
      "", "Example:",
      "  docx text replace /input.docx --find Draft --with Final --first \\",
      "    --track-changes --author Ada --timestamp 2026-04-03T02:01:00Z --output /out/reviewed.docx");
    if (["controls.list", "controls.set"].includes(id)) lines.push("", "Controls are indexed individually, including nested and unsupported kinds; ordinals are one-based inside the selected owner.", "Inspection returns stored IDs/tags/aliases, lock mode, placeholder/binding descriptors, typed values, declared choices and picture relationships.", "No controls get route is declared. Use controls bind for declared binding synchronization. Available in the ordered utility batch with the same fill/refusal profile.");
    if (id === "controls.set") lines.push("", "Choose exactly one: --text STRING | --checked true/false | --choice VALUE | --date YYYY-MM-DD | --file PATH.", "Choose one control ordinal or whole token; use --all explicitly inside the scope. Text-range tokens do not select controls.", "Successful filling, including empty text, clears showingPlcHdr and preserves unrelated properties. Parent replacement erasing nested controls rejects.", "Selected controls and ancestors must be unlocked. Bound filling rejects; it does not detach dataBinding.", "Choices use declared values and render their labels. Checkbox glyph/font mappings must be declared.", "Dates use admitted numeric Gregorian formats and explicit en-US/en-GB or absent language; no host locale is consulted.", "Pictures replace one admitted existing internal DrawingML occurrence with bounded PNG; preserve geometry/crop/alt and shared old resources.", "Validate every all-selected candidate before staging. Kind mismatches and unsupported structures fail atomically.");
    if (["revisions.accept", "revisions.reject"].includes(id)) lines.push("", "Choose one: --revision NUMBER in its scoped owner, a whole --select revision token, or --all inside the selected scope.", "Text-range tokens do not select revisions. No match rejects unless --allow-empty; reruns resolve against the new input.", "Validate every selected revision before mutation. Preserve unselected changes, required owners and faithful annotation/bookmark/field ranges.", "Only admitted inline text and exposed-field run/paragraph property history are editable; unsupported nested, compound, move/table/section and opaque review rejects atomically.", "Reports retain before identities; removed review tokens are not live. Available in the ordered utility batch; use schema for bounded live model routes.");
    if (id === "revisions.add") lines.push("", "--kind insert requires --text; empty insertion requires --allow-empty.", "Insert at a collapsed paragraph/run token or append to selected paragraph/run text. --kind delete forbids --text and requires nonempty selected text.", "Provide explicit --author and UTC --timestamp. Use --all for scoped creation; affected unsafe structures reject before mutation.", "Acceptance/rejection is a separate bounded subset. Available in the ordered utility batch; use schema for bounded live model routes.");
    if (id === "create") lines.push("", "Content: version 1 blocks; optional page, styles and theme settings for new packages.", "Defaults: DOCX, Transitional, US Letter portrait, one-inch margins and Normal style.", "Template blocks append before final section properties; kind/dialect and existing settings are retained.", "No executable templates, field evaluation, font discovery or automatic timestamps.");
    if (id === "inspect") lines.push("", "Theme/font inventory: fontResources contains schemes, table entries, embedding bindings and reference diagnostics.", "Resolved references identify stored package slots; availability and licensing remain unknown.", "Use runs set or styles set/defaults set for typed font/theme references. Embedded font mutation is unsupported.");
    if (id === "tables.add") lines.push("", "Rows and cols are required. Default: container width, equal columns, autofit true.",
      "Append to a story or cell; a paragraph anchor inserts after it, or use --before.",
      "A collapsed paragraph token inserts at a Unicode caret and retains the suffix section.",
      "--repeat-header true repeats the first row; --header-rows selects a leading count.",
      "--content-json/--content-file supplies one typed table matching rows and cols.",
      "Formatting may be direct or in that table; duplicate sources reject. Nested blocks retain terminal paragraphs.",
      "Use tables set for cell values/formatting and tables rows/columns add/remove for explicit structural edits. Use tables merge/split for spans. Live table operations are available through declared typed model batches.");
    if (["tables.get", "tables.set"].includes(id)) lines.push("", "Coordinates are 1-based: --table 1 --cell B2, or an unambiguous --select TOKEN.");
    if (id === "tables.get") lines.push("Read each physical anchor once, with logical spans, omitted slots and exact text.");
    if (id === "tables.merge") lines.push("", "Select a table and top-left --from A1 / bottom-right --to B2 corners.", "--join paragraphs preserves rich blocks in row order; --join reject accepts only empty cells.", "Partial overlaps, omitted slots and range markers reject before publication.");
    if (id === "tables.split") lines.push("", "Select a logical cell. Rows/cols must divide its existing merged grid slots exactly.", "--distribute anchor retains all blocks in the first cell; paragraphs requires exactly one paragraph per resulting cell.", "Covered coordinates identify the whole owner for this explicit operation.");
    if (id === "tables.set") lines.push("Set changes values or formatting only; growth and deletion require explicit row/column operations.",
      "Text requires a cell. Covered coordinates reject writes unless --covered owner is explicit.",
      "--text replaces the whole cell content: it rebuilds paragraphs and resets paragraph/run formatting.",
      "Cell properties and merge spans remain unless explicitly edited. Admitted native nested tables are removed.",
      "Fields, opaque content and other unsafe structures still reject destructive replacement.",
      "To replace matching text and preserve existing paragraph/run formatting, use scoped text replace:",
      "  docx text replace INPUT --table 1 --cell A1 --find Corner --with Revised --all --output OUTPUT",
      "Replacement text inherits the first matched run's formatting; --bold/--italic explicitly override it.");
    if (["tables.rows.add", "tables.rows.remove", "tables.columns.add", "tables.columns.remove"].includes(id)) lines.push("",
      "Select one table using --table or --select. Indexes are 1-based.",
      "Add inserts before the given index; count+1 appends. Omitted add index appends.",
      "Remove requires an existing index and leaves at least one row and column.",
      "Insertion and column removal require an unmerged rectangular grid. Row removal through vertical spans requires --join paragraphs and preserves surviving owner content.");
    if (id === "text.range") lines.push("", "Select one paragraph or run using its existing owner selectors or --select TOKEN.",
      "--start and --end are zero-based, half-open Unicode scalar offsets relative to that owner, not UTF-16 units; an emoji counts as one scalar.",
      "Plain stdout is the token alone; --json returns data.location and locations. The input remains unchanged.",
      "Paragraph tokens support bookmarks/comments; comment endpoints must be whole-run boundaries. Run tokens retain run-relative offsets.",
      "Recreate tokens after editing the input; stale fingerprints, out-of-bounds ranges and structural barriers reject.",
      "Example: an emoji, a space, then Alpha uses --start 2 --end 7 to select Alpha.");
    if (id === "comments.add") lines.push("", "Use a nonempty paragraph range whose endpoints align with whole runs; partial runs and unsafe structures reject.",
      "Example for a paragraph containing the whole-run word proposal:",
      '  range=$(docx text range input.docx --paragraph 1 --start 0 --end 8)',
      '  docx comments add input.docx --select "$range" --text "Review this" --author Reviewer --timestamp 2026-12-11T00:00:00Z -o commented.docx');
    if (id.startsWith("bookmarks.")) {
      lines.push("", "Inspect paired ranges and structural issues; markers preserve unrelated fields and annotations.");
      if (id === "bookmarks.add") lines.push("Use --select TOKEN for a nonempty paragraph range with half-open Unicode scalar offsets.", "Multi-run and table-cell paragraphs are supported.",
        "Example for a paragraph containing Alpha:",
        '  range=$(docx text range input.docx --paragraph 1 --start 0 --end 5)',
        '  docx bookmarks add input.docx --select "$range" --name release_point -o bookmarked.docx');
      if (id === "bookmarks.set") lines.push("--references update rewrites supported internal links and REF/PAGEREF fields; reject refuses referenced names.");
      if (id === "bookmarks.remove") lines.push("--references remove unwraps supported references while preserving visible results; reject refuses referenced names.");
      lines.push("Unsupported reference structures and unsafe range boundaries reject before publication.");
    }
    if (["fields", "toc", "captions"].includes(id.split(".")[0]!)) lines.push("", "Never execute field instructions or recalculate pagination. Results are stored caches.", "Add appends to a selected paragraph. TOC defaults to levels 1-3 and update true; fields default to update false.", "Captions default to a dirty SEQ field; --static true emits label/text only. Existing sequence names require explicit --sequence reuse.", "Typed instruction edits require explicit target for REF/PAGEREF/SEQ. Shared stories and live field models remain unsupported.");
    if (["fields.set", "toc.set", "captions.set"].includes(id)) lines.push("Set preserves omitted flags and existing contents.",
      id === "fields.set" ? "--result replaces only the selected field cache; nested outer cache replacement rejects."
        : "--text replaces only the selected TOC/SEQ cache; nested outer cache replacement rejects.");
    if (id === "fields.set") lines.push("", "Example for a simple SEQ Figure field with cached result 1:",
      "  docx fields set input.docx --field 1 --result 2 -o updated.docx",
      "This stores 2 as the cached result and preserves the SEQ instruction; no sequence evaluation or pagination occurs.", "");
    if (id === "fields.set") lines.push("Use --checked true|false to set an enabled legacy FORMCHECKBOX current value. Preserve its default, labels and cached text; do not combine checked with other field effects.");
    if (id === "fields.list") lines.push("Legacy FORMCHECKBOX fields include checked: the explicit current state, or the default when no override exists. SDT checkbox controls use controls list/set instead.");
    if (id.startsWith("notes.")) {
      lines.push("", "Note positions are one-based; stored IDs are separate from display numbering.", "Preserve document and section numbering/restart rules; no pagination or displayed-number calculation.");
      if (id === "notes.add") lines.push("--kind is required; text defaults empty. Insert into a selected body paragraph.");
      if (id === "notes.set") lines.push("Replacing a multiply referenced body requires --shared, a bare switch (no value). Text replacement retains required note markers.",
        "Example for the first footnote body, referenced from two places:",
        "  docx notes set input.docx --kind footnote --note 1 --shared --text Revised -o updated.docx",
        "Both references retain their IDs and point to the updated body. Omitting --shared refuses the edit.");
      if (id === "notes.remove") lines.push("Use --reference N for one shared reference or --references all for every reference.", "Remove a body only when no references remain. Required separators survive.");
      if (id === "notes.add" || id === "notes.remove") lines.push("--renumber preserve is the default; document-order reallocates storage IDs and updates their references.");
    }
    if (id.startsWith("links.")) {
      lines.push("", "Never fetch links. External targets allow absolute https/http/mailto URLs.");
      if (["links.add", "links.set"].includes(id)) lines.push("Use exactly one of --target URL or --bookmark NAME (an internal anchor).", id === "links.add" ? "Append --text to a selected paragraph; existing runs stay unchanged." : "Retarget the selected link; preserve label runs and formatting.");
      if (id === "links.remove") lines.push("Unwrap the visible label by default; --delete-content explicitly deletes it.");
      lines.push("Shared header/footer utility link edits remain pending; live hyperlink traversal is available through typed model batches.");
    }
    if (id === "lists.add") lines.push("", "Append to the body or a selected cell; a paragraph anchor inserts after it.",
      "Defaults: level 0, start 1, empty text. Levels are 0-8.",
      "Without --start, a compatible anchor continues its existing list.",
      "An explicit --start creates a separate instance, including when it is 1.",
      "A different kind can extend an unused simple level into a mixed list.",
      "Existing items keep their formats; other definitions create a separate list.");
    if (id === "lists.set") lines.push("", "Select existing list paragraphs; --all stays inside the chosen scope.",
      "--restart true isolates selected items; --start requires restart true.",
      "An omitted restart start uses the level definition's starting value.");
    if (["lists.add", "lists.set"].includes(id)) lines.push("", "Picture bullets and unsupported numbering schemes remain unchanged.",
      "Edits requiring their interpretation are rejected. Model batches remain pending.");
    if (id === "xml.get") lines.push("", "Select one absolute OPC name with --part; no basename or wildcard matching.",
      "--raw is byte-exact, including BOM and encoding. Default JSON uses base64.",
      "--pretty is UTF-8 display serialization, not byte-exact XML; existing text whitespace is retained.");
    if (id === "xml.set") lines.push("", "--file supplies a complete XML document, never a fragment or expression.",
      "Root expanded name, document kind/dialect and package references must remain valid.",
      "Opaque content must retain its structural position and namespace context; protected/signed inputs reject.");
    if (id === "text.get") lines.push("", "Alias: docx text INPUT [OPTIONS]. View defaults to final.",
      "Hidden text is included; formatting is direct context, without style resolution.",
      "Field instructions and drawing/equation text are omitted.",
      "Order: body, headers, footers, footnotes, endnotes, comments, text boxes.",
      "Shared parts appear once. Notes/comments: canonical part, then numeric ID.",
      "Paragraph/row: LF; cell/tab: TAB; story: two LFs; page: FF; column: VT.",
      "Cached page breaks add nothing. No extra trailing separator is appended.");
  }
  if (documentBatchOperations.includes(id)) {
    for (const [index, line] of lines.entries()) lines[index] = line.replaceAll("Generic utility batches", "Unregistered utility batches").replaceAll("utility batch execution", "unregistered utility batch execution").replaceAll("Utility batch", "Unregistered utility batch").replaceAll("ordered batches remain unsupported", "unregistered ordered batches remain unsupported");
    lines.push("", "This operation supports the admitted ordered utility batch subset; later selections resolve against staged state. Use schema to discover individual typed model routes and their supported subsets.");
  }
  return formatDiscoveryLines(lines, budget);
}

function discoveryTextBytes(text: string, budget: DocumentBudget): number {
  let bytes = 0;
  for (let index = 0; index < text.length;) {
    const end = Math.min(text.length, index + 512);
    budget.charge("work", end - index);
    for (; index < end; index++) {
      const code = text.charCodeAt(index);
      if (code < 128) bytes++;
      else if (code < 2048) bytes += 2;
      else if (code >= 0xd800 && code <= 0xdbff && text.charCodeAt(index + 1) >= 0xdc00 && text.charCodeAt(index + 1) <= 0xdfff) {
        bytes += 4; index++;
      } else bytes += 3;
    }
    budget.check("serializedOutput", bytes);
  }
  return bytes;
}

function formatDiscoveryLines(lines: readonly string[], budget: DocumentBudget): string {
  const wrapped: string[] = [];
  let bytes = 0;
  const append = (line: string) => {
    bytes += discoveryTextBytes(line, budget) + 1;
    budget.check("serializedOutput", bytes);
    // Retain the line and both UTF-16 strings produced by join + newline.
    budget.charge("retainedBytes", (line.length + 1) * 6);
    wrapped.push(line);
  };
  for (const source of lines) {
    budget.charge("work", source.length);
    budget.charge("retainedBytes", source.length * 2);
    let line = escapeTerminalText(source);
    const indent = line.slice(0, line.length - line.trimStart().length);
    while (line.length > 140) {
      const space = line.lastIndexOf(" ", 140);
      const end = space > indent.length ? space : 140;
      append(line.slice(0, end));
      line = indent + line.slice(end).trimStart();
    }
    append(line);
  }
  return wrapped.join("\n") + "\n";
}

export function getDocxCommandGroup(path: string): readonly (readonly [string, DocxOperationSchema])[] {
  return Object.entries(docxOperationSchemas).filter(([id, declaration]) =>
    declaration.transport !== "typed-batch" && id.startsWith(path + "."));
}

/** Read-only discovery over the maintained grammar; never acquires document inputs. */
export function getDocxDiscovery(invocation: DocxInvocation, budget = new DocumentBudget()): DocxDiscovery | undefined {
  const parsedBudget = docxInvocationBudgets.get(invocation);
  if (parsedBudget) budget = budget.lower(Object.fromEntries(Object.entries(budget.limits)
    .map(([name, ceiling]) => [name, Math.min(ceiling, parsedBudget.limits[name as keyof typeof parsedBudget.limits])])), parsedBudget.signal);
  const input = record(invocation, ["operation", "inputs", "options"]);
  const options = record(input.options);
  const selected = options.operation as string | undefined;
  const group = input.operation === "help" && typeof selected === "string" && !Object.hasOwn(docxOperationSchemas, selected)
    ? getDocxCommandGroup(selected) : [];
  // A command group filters help; it is not an executable engine operation.
  invocation = validateDocxInvocation(group.length
    ? { ...input, options: { ...options, operation: undefined } }
    : invocation, budget);
  if (!docxOperationSchemas[invocation.operation]?.discovery || invocation.inputs.length) return undefined;
  if (invocation.options.limit !== undefined) budget = budget.lower(Object.fromEntries(
    (invocation.options.limit as readonly { name: string; value: number }[]).map(item => [item.name, item.value])
  ));
  const bounded = (data: DocxDiscovery["data"], human: () => string): DocxDiscovery => {
    let humanText: string | undefined;
    const discovery = { data, get human() { return humanText ??= human(); } };
    if (invocation.options.json === true || invocation.operation === "schema") {
      const envelope = { version: 1, operation: invocation.operation, ok: true, data, warnings: [], errors: [], affected: 0, locations: [] };
      const bytes = measurePackageResourceSerialization(envelope, budget) + 1;
      budget.check("serializedOutput", bytes);
      // JSON string, newline concatenation (UTF-16), and the encoded output.
      budget.charge("retainedBytes", bytes * 5);
      budget.charge("work", bytes * 2);
    } else {
      const bytes = discoveryTextBytes(discovery.human, budget);
      budget.charge("retainedBytes", bytes);
      budget.charge("work", bytes);
    }
    return discovery;
  };
  if (invocation.operation === "version") return bounded(
    { name: "docx", version: metadata.version, schemaVersion: 1 },
    () => formatDiscoveryLines([`docx ${metadata.version}`], budget)
  );
  if (invocation.operation === "capabilities") {
    const data = capabilitiesData(budget);
    return bounded(data, () => capabilitiesHelp(data, budget));
  }
  const declarations = group.length ? group : selected ? [[selected, docxOperationSchemas[selected]!] as const] :
    Object.entries(docxOperationSchemas);
  if (invocation.operation === "help") {
    const data: DocxHelpData = { name: "docx", paths: declarations.map(([id, declaration]) => ({
      path: commandPath(id, declaration), usage: usage(id, declaration), description: description(id, declaration), operationIds: [id]
    })) };
    if (group.length) return bounded(data, () => formatDiscoveryLines([
      `docx ${selected!.split(".").join(" ")} — commands`, "",
      ...data.paths.flatMap(item => [`  ${item.usage}`, `    ${item.description}`, ""]),
      "Use docx help COMMAND PATH for options, selectors and supported subsets."
    ], budget));
    return bounded(data, () => selected ? details(selected, declarations[0]![1], budget) : formatDiscoveryLines([
      "docx — document utility", "", "Common tasks:",
      "  docx create -o empty.docx",
      "  docx text INPUT",
      "  docx text replace INPUT --find Draft --with Final --all -o final.docx",
      "  docx images list INPUT",
      "  docx images replace INPUT --image 1 --file emblem.png --in-place",
      "  docx tables set INPUT --table 1 --cell B2 --text Harbor --in-place",
      "  docx properties set INPUT --name title --value 'Coastal café' --in-place", "",
      "Use docx help COMMAND PATH for options, selectors and supported subsets; for example docx help images replace.",
      "Mutations require --output or --in-place unless --dry-run. Positions are one-based; --select uses a fresh fingerprinted location.", "",
      "Implemented commands and declared unsupported contracts (read/edit/reject):",
      ...declarations.filter(([, declaration]) => declaration.transport !== "typed-batch").map(([id, declaration]) => `  ${usage(id, declaration)} [${operationSupport(id, declaration)}]`), "",
      "Use docx help batch --operation ID for every typed model declaration; schema enumerates all declarations.",
      "Edit/read labels cover only admitted subsets. Reject labels are declared contracts without execution support.",
      "Aliases: --help, -h; --version."
    ], budget));
  }
  const data: DocxSchemaData = { schemaVersion: 1, validationProfiles: [documentValidationProfile], operations: declarations.map(([id, declaration]) => ({
    id, path: commandPath(id, declaration), input: getDocxOperationSchema(id, declaration.transport === "typed-batch" ? "batch" : "sdk"),
    result: id === "pack" ? archivePackingContract.result : id === "extract" ? archiveExtractionContract.result : id === "batch" ? documentBatchResultSchema() : styleModelBatchOperations.includes(id) ? styleModelOperationResultSchema(id) : objectOperationContracts[id]?.result ?? equationOperationContracts[id]?.result ?? diagramOperationContracts[id]?.result ?? chartOperationContracts[id]?.result ?? shapeOperationContracts[id]?.result ?? inspectionOperationMetadata[id]?.result ?? imageOperationContracts[id]?.result ?? rasterInsertionOperationContracts[id]?.result ?? imageLayoutOperationContracts[id]?.result ?? rasterReplacementOperationContracts[id]?.result ?? propertyOperationContracts[id]?.result ?? declaration.discovery?.result ?? { ...discoveryFailureSchema(id), description: "Only failures are specified here; operation not implemented." },
    featureIds: declaration.featureIds, support: operationSupport(id, declaration)
  })) };
  return bounded(data, () => {
    const bytes = measurePackageResourceSerialization(data, budget) + 1;
    budget.check("serializedOutput", bytes);
    budget.charge("retainedBytes", bytes * 4);
    budget.charge("work", bytes);
    return JSON.stringify(data) + "\n";
  });
}

function capabilitiesData(budget: DocumentBudget): DocxCapabilitiesData {
  const limits = Object.entries(budget.limits).filter(([, ceiling]) => ceiling !== Infinity).map(([name, ceiling]) => ({ name, ceiling }));
  const catalog: Omit<DocxCapabilitiesData["features"][number], "operationIds">[] = [
      { id: "F01", level: "edit", subsets: [{ name: "bounded-opc", level: "edit", reason: "Bounded ZIP/OPC read and validated publication; encrypted and multi-disk packages reject. Full schema validation is not provided." }], detected: null },
      { id: "F02", level: "edit", subsets: [{ name: "original-dialect", level: "edit", reason: "Admit Strict and Transitional dialects and edit only supported structures in the original dialect. No implicit conversion or full schema certification." }], detected: null },
      { id: "F03", level: "edit", subsets: [{ name: "macro-free-kinds", level: "edit", reason: "Read and create original DOCX and DOTX packages with explicit kind. Macro-enabled mutations reject; suffixes do not establish package kind." }], detected: null },
      { id: "F04", level: "preserve", subsets: [{ name: "opaque-xml-retention", level: "preserve", reason: "Namespace-aware bounded edits retain unmodified opaque XML. Recognition does not authorize semantic edits; affected unsupported structures reject." }], detected: null },
      { id: "F05", level: "read", subsets: [{ name: "declared-compatibility-profile", level: "read", reason: "Bounded logical reads use the declared understood-namespace profile. Unselected alternate branches remain preserved; unknown MustUnderstand requirements and affected unsupported branches reject. No blanket extension support." }], detected: null },
      { id: "F50", level: "edit", subsets: [{ name: "explicit-inventory-packing", level: "edit", reason: "Sorted authenticated VFS records, retained kind/dialect and exact opaque bytes; complete graph validation and one deterministic staged publication. No scanning or ambient files." }, { name: "exclusive-archive-extraction", level: "read", reason: "Whole namespace admission, exact all/media-only bytes and optional pretty XML into a new explicit tree; conditional VFS directory/file creation and explicit partial-output consent. No rollback or live-model claim." }], detected: null }, { id: "F48", level: "read", subsets: [{ name: "bounded-comparison", level: "read", reason: "Explicit package payload/XML or story text/structure scope. Both inputs share cumulative retention, XML, work and change budgets; no rendering, ID renumbering or host I/O." }], detected: null }, { id: "F47", level: "edit", subsets: [{ name: "record-template-filling", level: "edit", reason: "Exact tagged control bindings across all stories, typed records and native nested rows/sections. Repeat depth (templateRepeatDepth) and records per region (templateRepeatItems) are unlimited unless explicitly configured with --limit. Cumulative budgets still apply. Empty arrays retain reusable cleared prototypes. IDs and occurrence-local relationships remap before one publication; no expressions or host access. Template apply is available in the ordered utility batch. Whole model APIs remain pending." }], detected: null }, { id: "F46", level: "edit", subsets: [{ name: "selective-sanitization", level: "edit", reason: "Fixed-order explicit properties/comments/revisions/links/objects actions with exact effects and retained gaps; unsupported affected review/objects reject before publication. No comprehensive privacy or recoverability promise; utility batches remain unsupported." }], detected: null }, { id: "F45", level: "edit", subsets: [{ name: "seeded-selected-dummy-text", level: "edit", reason: "Required seed, paragraph-local original vocabulary, explicit count or whitespace-delimited logical span count; retain formatting and nontext data. Not anonymization; no time, randomness, networking or external generator. Generic utility batches and live owners remain pending." }], detected: null }, { id: "F44", level: "edit", subsets: [{ name: "bounded-content-removal", level: "edit", reason: "Explicit paragraph/run scalar endpoints and marker inclusion; whole paragraphs, runs and tables. Section breaks, required empty paragraphs and all resource graphs survive. Affected annotations, notes, fields, review and graphics reject; no cross-container ranges, resource garbage collection or utility batches." }], detected: null }, { id: "F43", level: "edit", subsets: [{ name: "signature-structure-inventory", level: "read", reason: "Exact declared OPC origin, relationship and part roles, including external metadata; cryptographic validity is unknown." }, { name: "explicit-signature-removal", level: "edit", reason: "Complete safe signature graph and content-type removal with exact reports. Default mutations reject signed input; no signature regeneration. Explicit signature removal is available in the ordered utility batch before other edits." }], detected: null }, { id: "F40", level: "preserve", subsets: [{ name: "inert-object-inventory-extraction", level: "read", reason: "OLE/package relationships, shape-bound previews and shared resources; exact bounded VFS payload extraction. No activation, binary decoding or linked fetch. Macro/protection state remains unknown unless declared; external targets are redacted." }], detected: null }, { id: "F39", level: "edit", subsets: [{ name: "physical-equation-inventory", level: "read", reason: "Package-global physical outer math units with inert stored/global properties and inactive/opaque preservation." }, { name: "bounded-equation-fragments", level: "edit", reason: "Explicit whole-paragraph append or same-root unit replacement using matching-dialect bounded fragments. Full schema, evaluation, conversion, layout, rendering, utility batch execution and live math models remain unsupported." }], detected: null }, { id: "F38", level: "read", subsets: [{ name: "physical-diagram-inventory", level: "read", reason: "Package-global physical role candidates and native bindings with inert graph closure, including orphan parts. Preserve-only snapshots imply no semantic editing, activation, rendering, external acquisition or live model support." }, { name: "opaque-graphics-preservation", level: "preserve", reason: "Eligible unknown graphics and extensions remain separately qualified opaque observations, including inactive alternatives. Unknown-only evidence does not establish a known diagram; utility batch execution remains unsupported." }], detected: null }, { id: "F37", level: "read", subsets: [{ name: "physical-chart-part-inventory", level: "read", reason: "Package-wide definitions, including unreferenced parts, with ordered plot groups, indexed string/numeric/multilevel caches and inert formula metadata. Cached freshness unknown; no active occurrence, formula engine, workbook validation or rendering claim." }, { name: "opaque-chart-preservation", level: "preserve", reason: "Extension/wrong-profile definitions remain explicitly opaque. Workbook/style/color descriptors and physical graph references stay inert; utility batch and live models are unsupported." }], detected: null }, { id: "F36", level: "edit", subsets: [{ name: "native-shape-inventory", level: "read", reason: "Active native, Office and VML shape/group occurrences with hierarchy, stored metadata, text-box story owners and physical section references. No rendering, geometry editing or live drawing models." }, { name: "simple-text-box-assignment", level: "edit", reason: "Whole simple admitted ungrouped box text assignment replaces run formatting and retains paragraph properties/geometry. Preserving scoped text editors reuse carrier authority. Nested/grouped, linked, opaque, multiple-body and shared-header edits reject; no implicit shared edits or utility batch execution." }], detected: null }, { id: "F32", level: "edit", subsets: [{ name: "inline-png-jpeg-insertion", level: "edit", reason: "Original bounded utility insertion of admitted PNG/JPEG bytes into one whole paragraph or admitted body/cell/explicit header/note block container. Native per-axis DPI with independent 72 fallback, explicit physical units, checked contain/cover/stretch and decorative/alt intent. Known suffixes must match bytes; retained exact media and capability publication. Five-format header metadata characterization does not imply insertion of GIF/BMP/TIFF. Floating insertion uses the documented default anchor. SVG without a supplied fallback, pixel decoding and rendering remain unsupported. Live inline picture sizing and collection lookup are available through declared typed model routes. The separate static SVG/fallback insertion subset is qualified under F35." }, { name: "standalone-image-values", level: "read", reason: "Immutable PNG, JPEG, GIF, BMP and TIFF values with bounded headers, effective DPI, native and scaled lengths, owned bytes and compatibility SHA-1. No image-part, shape or collection authority; insertion support remains separate." }, { name: "raster-occurrence-replacement", level: "edit", reason: "Direct bounded PNG, JPEG, GIF, BMP and TIFF occurrence replacement clones and rebinds one drawing; explicit shared intent rebinds the resolved resource across physical owners. Default geometry and inactive references remain preserved. Linked or ambiguous alternate carriers reject. Explicit SVG/fallback replacement is qualified under F35. Declared image-part, drawing and collection model routes are available." }], detected: null }, { id: "F31", level: "read", subsets: [{ name: "image-inventory-extraction", level: "read", reason: "Bounded selected occurrence/resource inventory and exact original-byte VFS extraction with explicit manifest-inclusive publication intent. Unknown geometry/media stays null or opaque preserve-only; linked resources remain inert. No pixel decoding, DPI/native-size, rendering, live model or full image parity." }], detected: null }, { id: "F33", level: "edit", subsets: [{ name: "stored-image-layout", level: "read", reason: "Read admitted native extents, crop, rotation, flips, wrap, z-order, separate axis positions and alt/decorative metadata. Unsupported or invalid metadata stays null with warnings; no rendering is inferred." }, { name: "native-picture-layout", level: "edit", reason: "Direct bounded edits of coherent existing native picture extents, crop, transform, aspect locks and metadata; admitted anchors support separate axis frames, offsets or alignments, distances, stacking and explicit wrapping polygons. Exact media, relationships and admitted coherent alternate associations are preserved. Inline conversion and rendering remain unsupported. Live inline picture sizing and collection lookup are available through declared typed model routes." }], detected: null }, { id: "F34", level: "read", subsets: [{ name: "inert-image-alternatives", level: "read", reason: "Selected core-v1 carrier references and exact admitted internal alternate/fallback bytes; raw selected VML remains preserve-only. Inactive MCE evidence stays preserved; no Choice activation, unsupported decoding or external acquisition." }], detected: null }, { id: "F35", level: "edit", subsets: [{ name: "shared-image-owners", level: "read", reason: "Occurrence-local geometry and exact selected-owner references remain distinct from shared byte hashes. Unique groups after selection with first selected representative and no null-hash grouping; Live shared-image models remain pending." }, { name: "explicit-shared-raster-replacement", level: "edit", reason: "Explicit direct replacement targets the resolved internal resource across owner-local relationships, preserving geometry and reporting each physical owner. Filename and byte-hash equality never establish shared identity. Utility batch and live model execution remain pending." }, { name: "static-svg-fallback-insertion", level: "edit", reason: "Direct inline or floating insertion of bounded static safe SVG XML with explicitly supplied validated PNG, JPEG, GIF, BMP or TIFF fallback. Fallback pixel dimensions and per-axis DPI supply native geometry; original SVG/fallback bytes, distinct media parts and owner-local relationships form one coherent occurrence. No fetching, rasterization, pixel decoding, MCE activation or rendering parity. Live inline picture sizing and collection lookup are available through declared typed model routes." }, { name: "static-svg-fallback-replacement", level: "edit", reason: "Replace a raster occurrence or coherent SVG/raster pair with supplied admitted SVG and raster bytes. Preserve layout, original extension metadata and other owners; shared intent selects all owners of the raster resource. Linked, incomplete or ambiguous carriers reject before acquisition." }], detected: null }, { id: "F30", level: "edit", subsets: [{ name: "typed-document-properties", level: "edit", reason: "Read and explicitly set/remove admitted core, extended and custom scalar metadata. Exact qualified or unambiguous stored names; UTC whole-second utility strings and retained custom variants/IDs. Missing-part creation is explicit and collision-safe. Cached, opaque, invalid and ambiguous metadata stays read/preserve-only; unrelated timestamps, counts and XML remain unchanged. Live CoreProperties reads and setters also support typed model batches with explicit metadata for part creation. No automatic clocks, recalculation or corpus conformance claim." }], detected: null }, { id: "F28", level: "edit", subsets: [{ name: "control-values", level: "edit", reason: "Bounded plain/rich scalar text, declared checkbox glyphs, stored choice values, numeric Gregorian dates and existing internal PNG picture replacement. Indexed nested/unsupported controls remain inspected. Locked or bound filling, parent replacement erasing nested controls and unsupported affected structures reject atomically. Declared binding synchronization uses the separate controls bind route. Live model owners and ordered batches remain unsupported." }], detected: null }, { id: "F29", level: "edit", subsets: [{ name: "native-repetition", level: "edit", reason: "Bounded native block and unmerged grid-row repetition from exact scalar records, including empty reusable placeholders. Remap contained IDs, bookmarks, classic comments and admitted inline PNG drawings while retaining shared media. Affected bindings, locks, review, opaque structures and crossing ownership reject. Template apply, live owners and ordered batches remain pending." }, { name: "binding-synchronization", level: "edit", reason: "Declared tag keys identify one internal custom XML singleton and all complete scoped recipients, including aliases. Root-inclusive namespace-resolved child paths and explicit string/boolean/integer/double types preserve false, zero and empty values. Unresolved same-store recipients, incomplete scope, ambiguity and locks reject before publication. No binding detachment or resource fetch." }], detected: null }, { id: "F26", level: "edit", subsets: [{ name: "revision-decisions", level: "edit", reason: "Direct acceptance/rejection of ordinary inline text wrappers, complete non-overlapping same-story text move pairs and supported exposed-field run/paragraph property history. Scoped ordinal, whole revision token or explicit all; validate every selected candidate before edits, preserving unselected review and required owners. Select both move wrappers and all four named range endpoints together; partial, unmatched, nested, overlapping or cross-story moves reject. Compound/table/section/opaque review and affected field/control/range boundaries reject. Available in the ordered utility batch; use schema for bounded live model routes." }, { name: "tracked-text-creation", level: "edit", reason: "Explicit-author/time insertion, deletion and literal replacement on admitted scalar text ranges. Preserve original/final/all views and run properties; affected existing review and compound boundaries reject. Acceptance/rejection is a separate bounded subset; available in the ordered utility batch; use schema for bounded live model routes." }, { name: "revision-read-views", level: "read", reason: "Final/original/all text and run/paragraph property snapshots; IDs, authors and stored timestamps. Ordinary unrelated edits preserve review markup. Tracked creation and acceptance/rejection are separately bounded editing subsets." }], detected: null }, { id: "F27", level: "read", subsets: [{ name: "complex-revision-inventory", level: "read", reason: "Move wrappers/range markers and opaque table, section and extension revisions; complete ordinary text move decisions are supported under F26, while other affected complex edits reject." }], detected: null }, { id: "F25", level: "edit", subsets: [{ name: "classic-comments", level: "edit", reason: "Explicit author/time and run-boundary anchors in admitted body, footnote and endnote stories; utility shared-note occurrences, header/footer and nested-comment anchors reject. List/get/set/remove comments preserve unrelated annotations. Declared live comment owners and typed comment model batches support the bounded rich-content operations listed by schema." }, { name: "comment-extension-synchronization", level: "edit", reason: "Inventories extension parts and IDs; single-paragraph text edits retain thread links and resolution. Removal synchronizes verified IDs and people; surviving replies, opaque affected metadata and unverified structures reject. Thread authoring remains unsupported." }], detected: null }, { id: "F24", level: "edit", subsets: [{ name: "footnotes-endnotes", level: "edit", reason: "Read, insert, edit and remove notes and references with reserved separator preservation, scoped IDs and explicit shared-reference policies. Document and section numbering/restart rules remain intact; storage renumbering does not calculate pagination or displayed numbers. Live document model remains pending." }], detected: null }, { id: "F23", level: "edit", subsets: [{ name: "toc-caption-structures", level: "edit", reason: "Bounded TOC levels, inert caption sequences and static labels. Explicit cached text and dirty flags; no layout or sequence evaluation. Existing sequence collisions require explicit reuse." }], detected: null }, { id: "F22", level: "edit", subsets: [{ name: "cached-fields", level: "edit", reason: "List simple, complex and nested fields; edit supported plain cached results without execution. Preserve instructions, formatting and omitted flags. Create bounded fields and edit typed instructions. Nested-result replacement, shared-story editing and live model remain pending." }], detected: null }, { id: "F21", level: "edit", subsets: [{ name: "bookmark-ranges", level: "edit", reason: "List, create, rename and remove checked ranges; explicit reference policy for internal links and REF/PAGEREF fields. Multi-run paragraph and table-cell boundaries; stale, missing, duplicate and crossing structures checked. Complex reference removal, shared-story edits and general field/model APIs remain unsupported." }, { name: "hyperlinks", level: "edit", reason: "Create, list, retarget and unwrap direct paragraph hyperlinks; explicit label deletion. Inert HTTP/HTTPS/mailto and internal anchors, owner-scoped relationship cleanup. Shared story edits remain pending. Declared live hyperlink getters expose stored values through typed model routes." }], detected: null }, { id: "F20", level: "edit", subsets: [{ name: "logical-grid", level: "edit", reason: "Inspect logical owners and spans. Explicit rectangular merges join blocks in row order; split restores existing grid slots with anchor or paragraph distribution. Covered writes require owner intent. Row deletion preserves surviving spans. Omitted/wrapped grids, legacy merges and span insertion/column removal remain unsupported." }], detected: null }, { id: "F19", level: "edit", subsets: [{ name: "table-construction", level: "edit", reason: "Bounded rectangular grids, nested typed blocks, repeated leading headers, borders/shading, margins and row height/splitting. Selected cell values and table/row/cell formatting, explicit rectangular row/column insertion and deletion. Merged grids support explicit merge/split and row removal; omitted grids remain readable. Span insertion and column removal remain pending. Live table, row and cell owners are available through declared typed model routes." }], detected: null }, { id: "F18", level: "edit", subsets: [{ name: "multilevel-numbering", level: "edit", reason: "Bounded list add/set, levels 0-8, scoped IDs and start/restart overrides; resolve paragraph and numbering style links. Preserve mixed levels and unrelated opaque schemes/picture resources. Advanced level-definition setters and whole numbering-model coverage remain pending." }, { name: "owned-numbering-part-creation", level: "edit", reason: "Synchronous NumberingPart.new(ownerPackage) and missing-part getter creation return an attached live part with its dialect, content type and internal relationship staged together. Reuse preserves existing definitions; explicit creation validates the graph. Typed batch handles share owner budgets, rollback and one publication." }], detected: null }, { id: "F17", level: "edit", subsets: [{ name: "header-footer-stories", level: "edit", reason: "Noncreating reads of every variant; explicit shared edits, local clone/rebind and removal. Preserve cached fields and outgoing resources; scoped paragraph/text operations reuse story ownership. Whole-story text rejects fields, tables and opaque blocks. Declared live header/footer owners expose their bounded paragraph and table operations through typed model routes." }], detected: null }, { id: "F16", level: "edit", subsets: [{ name: "section-page-settings", level: "edit", reason: "Edit owner-local geometry, columns, section starts, page-number and first-page metadata; append sections and inventory inherited header/footer bindings. Even/odd policy is document-wide and requires explicit all-section scope. No pagination claim." }], detected: null }, { id: "F41", level: "preserve", subsets: [{ name: "package-resource-inventories", level: "read", reason: "Package-global customXML and glossary metadata, whole-part locations, ancillary closure and inert external references. Missing or ambiguous metadata remains preserved with bounded warnings; no content dump, import, schema fetch or semantic editing." }, { name: "opaque-package-retention", level: "preserve", reason: "Retain unedited ancillary payloads and relationship XML across admitted mutations. Bound raw replacements and unsupported same-store recipients reject rather than detach or partially synchronize." }], detected: null }, { id: "F42", level: "read", subsets: [{ name: "settings-and-protection", level: "read", reason: "Package-global stored settings, compatibility, field-update and font embedding flags; credential-free protection state. Only raw boolean field-update intent is editable. Protected packages and changed locked controls reject; unchanged locked owners survive scoped text replacement. Unknown settings remain preserved; no rights bypass, password verification or font installation." }, { name: "theme-and-font-resources", level: "read", reason: "Inspect theme colors, major/minor/script fonts, font tables, embedding metadata and reference diagnostics. Preserve embedded bytes and language metadata; embedded font mutation is unsupported. No installation, availability, licensing or rasterization inference." }], detected: null }, { id: "F15", level: "edit", subsets: [{ name: "title-and-heading-creation", level: "edit", reason: "Level 0 creates Title; levels 1-9 create paragraph headings through creation and paragraph insertion. Deterministic style IDs preserve conflicting user definitions and reuse compatible built-ins. Heading creation is also available through the typed Document.add_heading model route." }], detected: null }, { id: "F14", level: "edit", subsets: [{ name: "style-definitions", level: "edit", reason: "Paragraph, character and table styles; defaults, inheritance, linked styles and heading definitions. Latent defaults and individual visibility, priority, locking and gallery metadata are editable. Live style collections, inherited font/paragraph objects, latent entries and owned typed batches are implemented; use schema for implemented document content model operations and their supported subsets." }], detected: null }, { id: "F13", level: "edit", subsets: [{ name: "paragraph-editing", level: "edit", reason: "Direct paragraph properties and whole text; block and inline caret insertion with suffix retention. Explicit breaks, sorted tab stops, border sides and shading; style-owned paragraph model handles are implemented." }], detected: null }, { id: "F12", level: "edit", subsets: [{ name: "bounded-ordered-utility-batch", level: "edit", reason: `F47: Version 1 ordered typed operations with stable IDs, whole-array syntax admission, staged selections, shared budgets, final validation and one publication. Admitted IDs: ${documentBatchOperations.join(", ")}. Use schema to discover individual typed model routes and their supported subsets.` }, { name: "scoped-direct-run-formatting", level: "edit", reason: "Whole-run text assignment retains owning formatting; run or paragraph scalar ranges accept formatting only. Nullable direct properties, explicit font/theme references and half-point sizes. No style resolution, font loading or whole document model execution." }], detected: null }, { id: "F11", level: "edit", subsets: [{ name: "structured-creation", level: "edit", reason: "DOCX/DOTX, Strict/Transitional; original paragraphs/tables and explicit new-package settings; append-only supplied templates." }], detected: null }, { id: "F06", level: "read", subsets: [{ name: "inventory", level: "read", reason: "No rendering, linked-resource access or signature verification." }], detected: null }, { id: "F49", level: "read", subsets: [{ name: "core-v1", level: "read", reason: "Partial core-v1 validation only." }], detected: null }, { id: "F08", level: "read", subsets: [{ name: "logical-story-text", level: "read", reason: "Explicit story scopes and review views; hidden text included, cached field results only; no drawing/equation text or rendering." }], detected: null }, { id: "F09", level: "read", subsets: [{ name: "logical-unicode", level: "read", reason: "Unicode order and direct language/RTL/font properties; no shaping or style cascade." }], detected: null }, { id: "F07", level: "edit", subsets: [{ name: "explicit-xml-part", level: "edit", reason: "Validated whole-part replacement; immutable opaque content, no protection bypass; raw bytes or bounded display serialization." }], detected: null }, { id: "F10", level: "edit", subsets: [{ name: "literal-paragraph-text", level: "edit", reason: "Nonoverlapping original-text matches, run formatting preservation, explicit cardinality and bold/italic overrides; structural barriers, protected and shared parts guarded." }], detected: null }];
  return { input: null, features: catalog.map(feature => ({ ...feature, operationIds: Object.entries(docxOperationSchemas).filter(([, declaration]) => declaration.featureIds.includes(feature.id)).map(([id]) => id) })), host: { read: false, atomicReplace: false, transactions: false, binaryStdout: true }, limits, validationProfiles: [documentValidationProfile] };
}

/** Inspects admitted bytes without creating model definitions or acquiring ambient authority. */
export async function inspectDocxCapabilities(bytes: Uint8Array, context: { readonly limits: ArchiveLimits; readonly signal: AbortSignal; readonly budget?: DocumentBudget }, host: Partial<FuseFileSystem> = {}): Promise<DocxDiscovery> {
  const budget = context.budget ?? new DocumentBudget({}, context.signal);
  const base = capabilitiesData(budget);
  const inspected = await inspectDocument(bytes, { ...context, budget });
  const detections = new Map(inspected.features.map(feature => [feature.id, feature.detected]));
  const data: DocxCapabilitiesData = { ...base,
    host: { read: typeof host.read === "function", atomicReplace: typeof host.publish === "function", transactions: false, binaryStdout: true },
    features: base.features.map(feature => ({ ...feature, detected: feature.id === "F01" || feature.id === "F02" || feature.id === "F03" || feature.id === "F04" ? true : detections.get(feature.id) ?? null })),
    input: { signed: inspected.signed, protected: inspected.protected, unsupportedNamespaces: inspected.unsupportedNamespaces,
      unsupportedOperations: Object.entries(docxOperationSchemas).filter(([id, declaration]) => operationSupport(id, declaration) === "reject" || declaration.mutates && (inspected.signed && id !== "signatures.remove" || inspected.protected)).map(([id]) => id) }
  };
  measurePackageResourceSerialization(data, budget);
  let human: string | undefined;
  return { data, get human() { return human ??= capabilitiesHelp(data, budget); } };
}

function capabilitiesHelp(data: DocxCapabilitiesData, budget: DocumentBudget): string {
  return formatDiscoveryLines([
    "docx capabilities", "",
    ...data.features.flatMap(feature => [
      `${feature.id}: ${feature.level}; detected: ${feature.detected ?? "unknown"}`,
      ...feature.subsets.map(subset => `  ${subset.name}: ${subset.level} — ${subset.reason}`)
    ]),
    "", "Limits:",
    ...(data.limits.length ? data.limits.map(limit => `  ${limit.name}: ${limit.ceiling}`) : [""]),
    data.input ? "Unsupported namespaces: " + (data.input.unsupportedNamespaces.map(escapeTerminalText).join(", ") || "none detected") : "No input inspected; feature presence is unknown.",
    "Read returns stored data; preserve retains opaque content; edit covers only the listed subsets; reject has no execution support.",
    "Recognition and absence of a tag do not establish editing support."
  ], budget);
}
