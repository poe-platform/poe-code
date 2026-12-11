import { archiveSettings, type ArchiveContext } from "./archive.js";
import { openDocumentLocations } from "./locations.js";
import { validateDocxInvocation } from "./invocation.js";
import type { DocxOperationArguments } from "./operation-types.js";
import { resolveDocxSelection } from "./simple-selection.js";
import type { Location } from "./location-token.js";
import type { TextData } from "./text-traversal.js";

export type TextOptions = DocxOperationArguments<"text.get">;

/** Extract from owned bytes with explicit limits; no host filesystem or field execution. */
export async function extractDocumentText(input: Uint8Array, context: ArchiveContext, options: TextOptions = {}): Promise<TextData> {
  const settings = archiveSettings(context);
  const invocation = validateDocxInvocation({ operation: "text.get", inputs: ["document"], options }, settings.budget);
  const limits = invocation.options.limit as TextOptions["limit"];
  const budget = settings.budget.lower(Object.fromEntries((limits ?? []).map(item => [item.name, item.value])));
  const document = await openDocumentLocations(input, { ...settings, budget }, "inventory");
  return document.text(invocation.options as TextOptions);
}

/** Create a fingerprinted range without modifying the input or bypassing location guards. */
export async function createDocumentTextRange(input: Uint8Array, context: ArchiveContext, options: DocxOperationArguments<"text.range">): Promise<Location> {
  const settings = archiveSettings(context);
  const invocation = validateDocxInvocation({ operation: "text.range", inputs: ["document"], options }, settings.budget);
  const { start, end, limit } = invocation.options as DocxOperationArguments<"text.range">;
  const budget = settings.budget.lower(Object.fromEntries((limit ?? []).map(item => [item.name, item.value])));
  const document = await openDocumentLocations(input, { ...settings, budget }, "inventory");
  const [owner] = document.select(resolveDocxSelection(document, invocation), {}, "mutation");
  return document.range(owner!.token, start, end);
}
