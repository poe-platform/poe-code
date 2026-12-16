import type {PdfClipPath, PdfEvaluatedImage, PdfEvaluatedPath, PdfPaintOperation, PdfPathSegment, PdfRgbColor} from '../ast.js';
import {readStoredClips} from '../content/stored-clips.js';
import {readStoredPathBlockSteps} from '../content/stored-path.js';
import {glyphPaint} from './raster.js';

// A yielded promise reads caller-backed geometry/pixels. Buffered operations
// yield only strings; retained callers await reads before advancing the encoder.
type Steps<T = void> = Generator<string | Promise<void>, T, void>;
function* pixels(image: PdfEvaluatedImage, signal?: AbortSignal): Generator<Uint8Array | Promise<void>> {
 for (let at = 0; at < image.width * image.height * 4; at += 4096) {
  signal?.throwIfAborted();
  const length = Math.min(4096, image.width * image.height * 4 - at);
  if (image.decodedRgba) yield image.decodedRgba.subarray(at, at + length);
  else {
   let bytes!: Uint8Array;
   yield image.storedRgba!.storage.read(image.storedRgba!.position + at, length, signal ? {signal} : undefined).then(value => {bytes = value;});
   yield bytes;
  }
 }
}

/** Preflight before emitting anything: transparency and unsupported effects
 * require a composited raster fallback, never silently dropped painting. */
export function* canEncodePostscriptPaintSteps(operation: PdfPaintOperation, signal?: AbortSignal): Steps<boolean> {
 signal?.throwIfAborted();
 const value = operation.value;
 if (value.softMask || value.clipImages?.length || value.blendMode && value.blendMode !== 'Normal' && value.blendMode !== 'Compatible') return false;
 if (operation.kind === 'group') return false;
 if (value && 'transferMaps' in value && value.transferMaps) return false;
 if (operation.kind === 'image') {
  if ((!operation.value.decodedRgba && !operation.value.storedRgba) || operation.value.storedRgba?.palette) return false;
  for (const part of pixels(operation.value, signal)) {
   if (part instanceof Promise) yield part;
   else for (let at = 3; at < part.length; at += 4) if (part[at] !== 255) return false;
  }
  return true;
 }
 if (operation.kind === 'glyph' && operation.value.renderMode === 3) return true;
 const path = operation.kind === 'glyph' ? glyphPaint(operation.value) : operation.value;
 return !(path.fillColor && (path.fillAlpha ?? 1) < 1 || path.strokeColor && (path.strokeAlpha ?? 1) < 1 || path.softMask || path.transferMaps);
}

function* segments(values: Iterable<PdfPathSegment>): Steps {
 for (const segment of values) {
  switch (segment.kind) {
   case 'move': yield `${segment.x} ${segment.y} moveto\n`; break;
   case 'line': yield `${segment.x} ${segment.y} lineto\n`; break;
   case 'cubic': yield `${segment.x1} ${segment.y1} ${segment.x2} ${segment.y2} ${segment.x} ${segment.y} curveto\n`; break;
   case 'close': yield 'closepath\n'; break;
   case 'rect': yield `${segment.x} ${segment.y} moveto ${segment.width} 0 rlineto 0 ${segment.height} rlineto ${-segment.width} 0 rlineto closepath\n`; break;
  }
 }
}
function* pathData(path: Pick<PdfEvaluatedPath, 'segments' | 'storedSegments'>, signal?: AbortSignal): Steps {
 yield 'newpath\n';
 if (path.storedSegments) {
  for (const read of readStoredPathBlockSteps(path.storedSegments, signal)) {
   let block!: Iterable<PdfPathSegment>;
   yield read().then(value => {block = value;});
   yield* segments(block);
  }
 } else yield* segments(path.segments);
}
function color(value: PdfRgbColor): string { return `${value.r} ${value.g} ${value.b} setrgbcolor\n`; }
function* clip(value: PdfClipPath, signal?: AbortSignal): Steps {
 const path = 'segments' in value ? value : {segments: value, fillRule: 'nonzero'};
 yield* pathData(path, signal);
 yield path.fillRule === 'evenodd' ? 'eoclip newpath\n' : 'clip newpath\n';
}

/** Native Level 2 painting also runs unchanged on Level 3 interpreters. Glyphs
 * use the same font outlines as the other renderers, with no host font lookup. */
export function* encodePostscriptPaintSteps(operation: PdfPaintOperation, signal?: AbortSignal): Steps {
 signal?.throwIfAborted();
 if (operation.kind === 'group') throw new TypeError('PostScript paint must be preflighted');
 if (operation.kind === 'glyph' && operation.value.renderMode === 3) return;
 const value = operation.kind === 'glyph' ? glyphPaint(operation.value) : operation.value;
 yield 'gsave\n';
 if (value.clipRect) {
  const [x0, y0, x1, y1] = value.clipRect;
  yield `${x0} ${y0} ${x1 - x0} ${y1 - y0} rectclip\n`;
 }
 for (const item of value.clipPaths ?? []) yield* clip(item, signal);
 if (value.storedClipPaths) {
  const clips = readStoredClips(value.storedClipPaths, signal);
  try {
   for (;;) {
    let next!: Awaited<ReturnType<typeof clips.next>>;
    yield clips.next().then(value => {next = value;});
    if (next.done) break;
    yield* clip(next.value, signal);
   }
  } finally { yield clips.return(undefined).then(() => {}); }
 }
 if (operation.kind === 'image') {
  const image = operation.value;
  yield `[${image.matrix.join(' ')}] concat\n${image.width} ${image.height} 8 [${image.width} 0 0 -${image.height} 0 ${image.height}]\n{currentfile 3 string readhexstring pop} false 3 colorimage\n`;
  for (const part of pixels(image, signal)) {
   if (part instanceof Promise) yield part;
   else {
    let hex = '';
    for (let at = 0; at < part.length; at += 4) for (let channel = 0; channel < 3; channel++) hex += part[at + channel]!.toString(16).padStart(2, '0');
    yield hex;
   }
  }
  yield '\n';
 } else {
  const path = value as PdfEvaluatedPath;
  yield* pathData(path, signal);
  if (path.fillColor) yield `gsave\n${color(path.fillColor)}${path.fillRule === 'evenodd' ? 'eofill' : 'fill'}\ngrestore\n`;
  if (path.strokeColor) {
   // Paths are already in page space. Changing CTM after constructing the
   // path applies the original affine pen without transforming it twice.
   if (path.strokeMatrix) yield `[${path.strokeMatrix.join(' ')}] concat\n`;
   yield `${color(path.strokeColor)}${path.strokeWidth} setlinewidth\n${path.lineCap ?? 0} setlinecap\n${path.lineJoin ?? 0} setlinejoin\n${path.miterLimit ?? 10} setmiterlimit\n[`;
   if (path.storedDash) {
    const dash = path.storedDash;
    for (let at = 0; at < dash.length; at += 512) {
     let bytes!: Uint8Array;
     yield dash.storage.read(dash.position + at * 8, Math.min(512, dash.length - at) * 8, signal ? {signal} : undefined).then(value => {bytes = value;});
     const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.length);
     for (let offset = 0; offset < bytes.length; offset += 8) yield `${view.getFloat64(offset, true)} `;
    }
   } else for (const dash of path.dashArray ?? []) yield `${dash} `;
   yield `] ${path.dashPhase ?? 0} setdash\nstroke\n`;
  }
 }
 yield 'grestore\n';
}
