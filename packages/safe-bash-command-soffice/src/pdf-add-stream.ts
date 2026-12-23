import type {PagedStorage} from "@poe-code/safe-fs/storage";
import type {RetainedSofficeContext, SofficeSnapshot} from "./retained-input.js";
import {RetainedOfficeBlocks} from "./retained-office-blocks.js";
import {retainDocxText} from "./retained-docx-text.js";
import {retainOdtText} from "./retained-odt.js";
import {retainTextOdt} from "./retained-odt-writer.js";

/** Hybrid PDFs store the full editable model, independently of PDF page selection. */
export async function retainPdfSource(storage: PagedStorage, source: SofficeSnapshot, context: RetainedSofficeContext,
  inputPath: string, wordPackage: boolean, filterOptions?: string) {
  let filter;
  try {filter = JSON.parse(filterOptions ?? "{}");} catch {return;}
  const enabled = filter?.IsAddStream?.value ?? filter?.IsAddStream;
  if (enabled !== true && enabled !== "true") return;
  const document = new RetainedOfficeBlocks(storage, context.signal);
  document.preserveTextCase = true;
  document.preserveHiddenText = true;
  document.retainTableNotes = true;
  if (wordPackage) await retainDocxText(storage, source, context, "\n\n", undefined, document, "all", undefined, 12);
  else await retainOdtText(storage, source, context, {blocks: document});
  // An attachment has no output directory. Resolve external references against
  // the input (ODF links are relative to the package's content.xml member).
  return retainTextOdt(storage, document, context.signal, wordPackage ? inputPath : `${inputPath}/content.xml`);
}
