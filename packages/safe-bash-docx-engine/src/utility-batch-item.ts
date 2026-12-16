import { archiveSettings } from "./archive.js";
import type { DocxBatchOperation } from "./invocation.js";
import { documentBatchActions } from "./batch-operations.js";
import type { DocumentSession } from "./document-session.js";
import { docxOperationSchemas } from "./operation-schema.js";
import { parseDocumentXml } from "./package-xml.js";
import { encodeGeneratedLocation as encodeLocation, type Location } from "./location-token.js";
import type { DocumentBudget } from "./budget.js";
import { admittedXml } from "./admission.js";
import { documentDialects } from "./dialect.js";
import { styleIds } from "./style-properties.js";
import type { DocumentBatchItemResult } from "./batch.js";

function rebaseLocations(value: unknown, generation: number, beforeGeneration: number, budget: DocumentBudget): unknown {
  budget.charge("work", 1);
  if (!value || typeof value !== "object") return value;
  if (Array.isArray(value)) return value.map(item => rebaseLocations(item, generation, beforeGeneration, budget));
  const record = value as Record<string, unknown>;
  if (typeof record.token === "string" && record.token.startsWith("docx-loc-v1.") && record.value && typeof record.value === "object") {
    const location = value as Location;
    const payload = { ...location.value, generation };
    return { ...location, value: payload, token: encodeLocation(payload) };
  }
  return Object.fromEntries(Object.entries(record).map(([key, child]) => [key, rebaseLocations(child, key === "before" ? beforeGeneration : generation, beforeGeneration, budget)]));
}

/** Runs one admitted utility operation against the current unpublished session. */
export async function executeUtilityBatchItem(input: Uint8Array, item: DocxBatchOperation, id: string, session: DocumentSession) {
  const { budget } = archiveSettings(session.context);
  let addedStyles: ReadonlySet<string> | undefined;
  const mutates = docxOperationSchemas[item.operation]!.mutates;
  const beforeGeneration = session.generation;
  const previousMatches = budget.usage.matches;
  const arguments_ = { ...item.arguments, ...(mutates ? { output: "-" } : {}) };
  const priorStyles = item.operation === "styles.add" ? await session.snapshot() : undefined;
  const data = rebaseLocations(await documentBatchActions.get(item.operation)!(input, { ...item, arguments: arguments_ }, session.context), session.generation, beforeGeneration, budget);
  if (priorStyles) {
    const edge = priorStyles.package.relationships("/" + priorStyles.mainPart).find(edge => edge.reltype === `${documentDialects[priorStyles.dialect].r}/styles` && !edge.is_external);
    const member = edge && priorStyles.members.find(member => member.name === edge.target_part.name);
    const previousIds = member ? styleIds(priorStyles[admittedXml]?.get(member.bytes) ?? parseDocumentXml(member.bytes, {}, budget).root, budget) : new Set<string>();
    budget.charge("retainedBytes", previousIds.size * 32 + 64);
    const ids = (data as { changes: readonly { id: string }[] }).changes.filter(change => !previousIds.has(change.id)).map(change => change.id);
    budget.charge("retainedBytes", ids.reduce((size, id) => size + id.length * 4 + 32, 64));
    addedStyles = new Set(ids);
  }
  const record = data as { changed?: boolean; changes?: readonly { after?: Location | null }[]; removedParts?: readonly string[]; items?: readonly { location?: Location }[]; item?: { location: Location }; warnings?: readonly { code: string; message: string }[] };
  const affected = mutates && record.changed !== false ? record.changes?.length ?? record.removedParts?.length ?? 0 : 0;
  const matches = mutates ? record.changes?.length ?? 0 : record.items?.length ?? (record.item ? 1 : 0);
  budget.charge("matches", Math.max(0, matches - (budget.usage.matches - previousMatches)));
  const locations = record.changes ? record.changes.flatMap(change => change.after ? [change.after] : []) : record.items?.flatMap(item => item.location ? [item.location] : []) ?? (record.item ? [record.item.location] : []);
  const resultData = item.operation === "properties.get" ? { item: record.items![0] } : item.operation === "properties.list" ? { items: record.items }
    : ["images.list", "images.get", "custom-xml.list", "glossary.list"].includes(item.operation) ? Object.fromEntries(Object.entries(data as Record<string, unknown>).filter(([key]) => key !== "warnings")) : data;
  const result: DocumentBatchItemResult = { id, version: 1, operation: item.operation, ok: true, data: resultData, warnings: record.warnings ?? [], errors: [], affected, locations };

  const changeData = result.data as { changes?: readonly { kind: string; id?: string; before?: Location | null; after?: Location | null }[] };
  const changes = (changeData.changes ?? []).map(change => {
    const kind = change.kind === "style" ? result.operation === "styles.add" ? addedStyles!.has(change.id!) ? "add" : "set" : result.operation.endsWith(".add") ? "add" : result.operation.endsWith(".remove") ? "remove" : "set" : change.kind === "insert" ? "add" : change.kind === "format" ? "set" : change.kind === "delete" ? "remove" : change.kind;
    return { kind: kind as "add" | "set" | "remove" | "replace", before: change.before ?? null, after: change.after ?? null };
  });
  return { result, changes, changed: record.changed === true };
}
