import type { PdfRect } from '@poe-code/pdf-ast';
import type { PdftocairoPlan } from './parse.js';

export function cairoPrintLayout(plan: PdftocairoPlan, mediaBox: PdfRect, cropBox: PdfRect, rotation: number) {
 const box = plan.noCrop ? mediaBox : cropBox;
 const width = Math.abs(box[2] - box[0]), height = Math.abs(box[3] - box[1]);
 const sideways = rotation === 90 || rotation === 270;
 const displayW = sideways ? height : width, displayH = sideways ? width : height;
 const paper = !plan.origPageSizes && plan.paperW > 0 && plan.paperH > 0;
 const pageW = paper ? (displayW > displayH ? plan.paperH : plan.paperW) : displayW;
 const pageH = paper ? (displayW > displayH ? plan.paperW : plan.paperH) : displayH;
 // Print crops are points in the displayed page, independent of raster DPI.
 const cropW = Math.max(1, Math.min(plan.cropW || Math.ceil(displayW), Math.ceil(displayW - plan.cropX)));
 const cropH = Math.max(1, Math.min(plan.cropH || Math.ceil(displayH), Math.ceil(displayH - plan.cropY)));
 let scale = Math.min(pageW / cropW, pageH / cropH);
 if (scale > 1 && !plan.expand || scale < 1 && plan.noShrink) scale = 1;
 const left = plan.noCenter ? 0 : (pageW - cropW * scale) / 2;
 const bottom = plan.noCenter ? 0 : (pageH - cropH * scale) / 2;
 return { box, pageW, pageH, cropW, cropH, scale, left, bottom };
}

export function cairoPdfLayout(plan: PdftocairoPlan, mediaBox: PdfRect, cropBox: PdfRect, rotation: number, userUnit: number) {
 // The copied page retains UserUnit, so paper points must use its coordinate units.
 const layout = cairoPrintLayout({ ...plan, paperW: plan.paperW / userUnit, paperH: plan.paperH / userUnit }, mediaBox, cropBox, rotation);
 const { box, cropW, cropH, scale, left, bottom } = layout;
 const width = Math.abs(box[2] - box[0]), height = Math.abs(box[3] - box[1]);
 const sideways = rotation === 90 || rotation === 270;
 const pageW = sideways ? layout.pageH : layout.pageW, pageH = sideways ? layout.pageW : layout.pageH;
 const w = sideways ? cropH : cropW, h = sideways ? cropW : cropH;
 let x = plan.cropX, y = height - plan.cropY - h;
 let targetX = left, targetY = bottom;
 if (rotation === 90) { x = plan.cropY; y = plan.cropX; targetX = pageW - bottom - w * scale; targetY = left; }
 else if (rotation === 180) { x = width - plan.cropX - w; y = plan.cropY; targetX = pageW - left - w * scale; targetY = pageH - bottom - h * scale; }
 else if (rotation === 270) { x = width - plan.cropY - w; y = height - plan.cropX - h; targetX = bottom; targetY = pageH - left - h * scale; }
 x += box[0]; y += box[1];
 const outputBox: PdfRect = [0, 0, pageW, pageH];
 const contentWrapper: readonly [string, string] = [`q\n${scale} 0 0 ${scale} ${targetX - x * scale} ${targetY - y * scale} cm\n${x} ${y} ${w} ${h} re W n\n`, '\nQ\n'];
 return { mediaBox: outputBox, cropBox: outputBox, contentWrapper };
}
