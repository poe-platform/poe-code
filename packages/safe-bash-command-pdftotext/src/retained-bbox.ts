import type { textPageGeometry } from "./text-geometry.js";
import type { PdfRetainedPage, PdfIndexStorage, PdfRect, PdfStoredTextLine } from "@poe-code/pdf-ast";
import { escapeXml } from "./text-markup.js";
export interface RawTextGeometry extends ReturnType<typeof textPageGeometry> {
  readonly crop?: readonly [number, number, number, number];
}
interface BboxOptions { readonly onAllocation?: (bytes: number) => void; readonly tsv?: boolean; readonly raw: boolean; readonly layout: boolean; readonly colspacing?: number; readonly resolution: number; readonly bboxLayout: boolean; readonly nodiag: boolean; readonly clip: boolean; readonly signal: AbortSignal }
/** Revisit indexed geometry to format enclosing boxes without keeping word or
 * line arrays. Text remains in caller backing until its word is emitted. */
export async function* streamTextGeometryPage(page: PdfRetainedPage, storage: PdfIndexStorage, geometry: RawTextGeometry,
  options: BboxOptions): AsyncGenerator<Uint8Array, boolean, void> {
  const index = await page.indexText(storage, { ...(options.onAllocation ? { onAllocation: options.onAllocation } : {}), pageBounds: geometry.pageBounds, textTransform: geometry.textTransform, splitReversedGlyphs: true, mode: options.raw ? "raw" : options.layout ? "layout" : "logical", colSpacing: options.colspacing, discardDiagonal: options.nodiag, clipText: options.clip, signal: options.signal });
  const encoder = new TextEncoder(), scale = options.resolution / 72; let failed = false, hasWords = false;
  function selected(box: PdfRect): PdfRect | undefined {
    const x = (box[0] + box[2]) / 2, y = (box[1] + box[3]) / 2, crop = geometry.crop;
    if (crop && !(x >= crop[0] && x <= crop[2] && y >= crop[1] && y <= crop[3])) return undefined;
    return box;
  }
  function union(a: PdfRect | undefined, b: PdfRect): PdfRect { return a ? [Math.min(a[0], b[0]), Math.min(a[1], b[1]), Math.max(a[2], b[2]), Math.max(a[3], b[3])] : b; }
  async function lineBounds(line: PdfStoredTextLine): Promise<PdfRect | undefined> {
    let box: PdfRect | undefined; for await (const word of line.words()) { const kept = selected(word.bbox); if (kept) box = union(box, kept); } return box;
  }
  function coordinates(box: PdfRect) {
    return `xMin="${(box[0] * scale).toFixed(6)}" yMin="${((geometry.height - box[3]) * scale).toFixed(6)}" xMax="${(box[2] * scale).toFixed(6)}" yMax="${((geometry.height - box[1]) * scale).toFixed(6)}"`;
  }
  function tsvCoordinates(box:PdfRect,precision:number){return [(box[0]*scale),((geometry.height-box[3])*scale),((box[2]-box[0])*scale),((box[3]-box[1])*scale)].map(value=>value.toFixed(precision)).join("\t");}
  const tsv=options.tsv===true;let blockIndex=0,flowIndex=-1,sourceBlock=0;
  let previousFlow:number|undefined,flowOpen=false;
  try {
    if(tsv)yield encoder.encode(`1\t${page.index+1}\t0\t0\t0\t0\t0.000000\t0.000000\t${geometry.reportedWidth.toFixed(6)}\t${geometry.reportedHeight.toFixed(6)}\t-1\t###PAGE###\n`);
    else yield encoder.encode(`  <page width="${geometry.reportedWidth.toFixed(6)}" height="${geometry.reportedHeight.toFixed(6)}">\n`);
    for await (const block of index.blocks()) {
      const flow = options.raw ? sourceBlock : block.flowIndex ?? sourceBlock;
      sourceBlock++;
      let blockBox: PdfRect | undefined;
      for await (const line of block.lines()) { const box = await lineBounds(line); if (box) blockBox = union(blockBox, box); }
      if (!blockBox) continue;
      if (flow !== previousFlow) {
        flowIndex++; blockIndex=0;
        if (!tsv && options.bboxLayout) {
          if (flowOpen) yield encoder.encode("    </flow>\n");
          yield encoder.encode("    <flow>\n");flowOpen=true;
        }
      }
      previousFlow=flow;
      if(tsv)yield encoder.encode(`3\t${page.index+1}\t${flowIndex}\t${blockIndex}\t0\t0\t${tsvCoordinates(blockBox,6)}\t-1\t###FLOW###\n`);
      else if (options.bboxLayout) yield encoder.encode(`      <block ${coordinates(blockBox)}>\n`);
      let lineIndex=0;
      for await (const line of block.lines()) {
        const box = await lineBounds(line); if (!box) continue;
        if(tsv)yield encoder.encode(`4\t${page.index+1}\t${flowIndex}\t${blockIndex}\t${lineIndex}\t0\t${tsvCoordinates(box,6)}\t-1\t###LINE###\n`);
        else if (options.bboxLayout) yield encoder.encode(`        <line ${coordinates(box)}>\n`);
        let wordIndex=0;
        for await (const word of line.words()) {
          const wordBox = selected(word.bbox); if (!wordBox) continue; hasWords = true;
          if(tsv)yield encoder.encode(`5\t${page.index+1}\t${flowIndex}\t${blockIndex}\t${lineIndex}\t${wordIndex}\t${tsvCoordinates(wordBox,2)}\t100\t`);
          else yield encoder.encode(`          <word ${coordinates(wordBox)}>`);
          for await (const text of word.text()) yield encoder.encode(tsv?text:escapeXml(text));
          yield encoder.encode(tsv?"\n":"</word>\n");wordIndex++;
        }
        if (!tsv&&options.bboxLayout) yield encoder.encode("        </line>\n");lineIndex++;
      }
      if (!tsv&&options.bboxLayout) yield encoder.encode("      </block>\n");blockIndex++;
    }
    if(flowOpen)yield encoder.encode("    </flow>\n");
    if(!tsv)yield encoder.encode("  </page>\n"); return hasWords;
  } catch (error) { failed = true; throw error; }
  finally { await index.close().catch(error => { if (!failed) throw error; }); }
}
