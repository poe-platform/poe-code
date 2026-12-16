import type { cairoPrintLayout } from "./pdf-layout.js";
import type {PdfDisplayList} from "@poe-code/pdf-ast";
import type {PdftocairoPlan} from "./parse.js";

/** Paint the rendered page using Level 2 RGB PostScript. The short data-source
 * string keeps interpreter memory bounded independently of the page width. */
export function postscriptPageHeader(page: number, width: number, height: number, layout: ReturnType<typeof cairoPrintLayout>, eps: boolean): string {
 const { pageW, pageH, cropW, cropH, scale, left, bottom } = layout;
 return `%%Page: ${page} ${page}\n${eps ? "" : `<< /PageSize [${pageW} ${pageH}] >> setpagedevice\n`}gsave\n0 0 ${pageW} ${pageH} rectclip\n${left} ${bottom} translate\n${cropW * scale} ${cropH * scale} scale\n${width} ${height} 8 [${width} 0 0 -${height} 0 ${height}]\n{currentfile 3 string readhexstring pop} false 3 colorimage`;
}

export function* postscriptPixels(pixels: Uint8Array): Generator<string> {
 for (let start = 0; start < pixels.length; start += 4096) {
  let hex = '';
  for (let at = start; at < Math.min(start + 4096, pixels.length); at += 4) {
   for (let channel = 0; channel < 3; channel++) hex += pixels[at + channel]!.toString(16).padStart(2, '0');
  }
  yield hex;
 }
}

/** Native page coordinates stay in points: resolution is only for fallback. */
export function postscriptVectorPageHeader(page: number, rotation: PdfDisplayList['rotation'], layout: ReturnType<typeof cairoPrintLayout>, plan: PdftocairoPlan): string {
 const {box, pageW, pageH, cropW, cropH, scale, left, bottom} = layout;
 const width = Math.abs(box[2] - box[0]), height = Math.abs(box[3] - box[1]);
 const displayHeight = rotation === 90 || rotation === 270 ? width : height;
 const transforms = {0: '1 0 0 1 0 0', 90: `0 -1 1 0 0 ${width}`, 180: `-1 0 0 -1 ${width} ${height}`, 270: `0 1 -1 0 ${height} 0`};
 return `%%Page: ${page} ${page}\n${plan.format === 'eps' ? '' : `<< /PageSize [${pageW} ${pageH}] >> setpagedevice\n`}gsave\n0 0 ${pageW} ${pageH} rectclip\n${left} ${bottom} translate\n${scale} ${scale} scale\n0 0 ${cropW} ${cropH} rectclip\n${-plan.cropX} ${cropH - displayHeight + plan.cropY} translate\n[${transforms[rotation]}] concat\n${-box[0]} ${-box[1]} translate\n`;
}
