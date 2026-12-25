import { PdfMemoryArena } from "./memory-budget.js";
import { preparePageAppearanceSteps } from "./content/appearance.js";
import {
  cosArray,
  cosDict,
  cosHexString,
  cosName,
  cosNumber,
  cosStream,
  cosString,
  dictGet,
  dictSet,
  type PdfContentNode,
  type PdfCosDict,
  type PdfCosNode,
  type PdfCosRef,
  type PdfCosStream,
  type PdfDisplayList,
  type PdfExtractedPage,
  type PdfExtractedTable,
  type PdfPathSegment,
  type PdfRgbColor,
} from "./ast.js";
import {
  evaluateContentStreamToDisplayList,
  extractPageAnnotations,
} from "./content/evaluator.js";
import { parseContentStream } from "./content/parser.js";
import { serializeContentAst } from "./content/serializer.js";
import type { ParsedCosDocument } from "./cos/parser.js";
import { redactPageContentAst, type RedactOptions } from "./edit/redact.js";
import { scaleAnnotationStyles, scalePageDestinations } from "./edit/scale-page.js";
import { extractTablesFromDisplayList } from "./extract/tables.js";
import { extractPageFromDisplayList, formatExtractedPageText, type ExtractTextOptions } from "./extract/text.js";
import {
  createStandard14FontDict,
  encodeWinAnsiBytes,
  measureStandard14TextWidth,
  type Standard14FontName,
} from "./fonts/standard14.js";
import { embedTrueTypeFontInCos, type ParsedTrueTypeFont } from "./fonts/truetype.js";
import { renderDisplayListToBitmap, renderDisplayListToPng, type RenderToPngOptions, type RgbaBitmap } from "./render/raster.js";

export function rgb(r: number, g: number, b: number): PdfRgbColor {
  return { r, g, b };
}

export interface PdfFontHandle {
  readonly kind: "standard14" | "truetype";
  readonly name: string;
  readonly standardName?: Standard14FontName | undefined;
  readonly truetype?: ParsedTrueTypeFont | undefined;
  widthOfTextAtSize(text: string, size: number): number;
}

export interface PdfImageHandle {
  readonly xobjectRef: PdfCosRef;
  readonly width: number;
  readonly height: number;
}

export interface DrawTextOptions {
  readonly x: number;
  readonly y: number;
  readonly size?: number | undefined;
  readonly fontSize?: number | undefined;
  readonly font?: PdfFontHandle | Standard14FontName | undefined;
  readonly fontName?: Standard14FontName | undefined;
  readonly color?: PdfRgbColor | undefined;
  readonly rotateRadians?: number | undefined;
}

export interface DrawRectOptions {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
  readonly fill?: PdfRgbColor | undefined;
  readonly stroke?: PdfRgbColor | undefined;
  readonly strokeWidth?: number | undefined;
}

export interface DrawLineOptions {
  readonly x1: number;
  readonly y1: number;
  readonly x2: number;
  readonly y2: number;
  readonly stroke?: PdfRgbColor | undefined;
  readonly strokeWidth?: number | undefined;
}

export interface DrawPathOptions {
  readonly fill?: PdfRgbColor | undefined;
  readonly stroke?: PdfRgbColor | undefined;
  readonly strokeWidth?: number | undefined;
  readonly fillRule?: "nonzero" | "evenodd" | undefined;
}

export interface DrawImageOptions {
  readonly x: number;
  readonly y: number;
  readonly width?: number | undefined;
  readonly height?: number | undefined;
}

export class PdfPage {
  readonly cosDoc: ParsedCosDocument;
  readonly pageRef: PdfCosRef;
  readonly pageDict: PdfCosDict;
  index: number;
  private cachedContentAst: PdfContentNode[] | undefined;
  private cachedContentsNode: PdfCosNode | undefined;
  private fontResourceCounter = 1;
  private xobjectResourceCounter = 1;
  private isolatedInitialStream: boolean;

  constructor(cosDoc: ParsedCosDocument, pageRef: PdfCosRef, pageDict: PdfCosDict, index: number) {
    this.cosDoc = cosDoc;
    this.pageRef = pageRef;
    this.pageDict = pageDict;
    this.index = index;
    this.isolatedInitialStream = !dictGet(this.pageDict, "Contents");
  }

  get dict(): PdfCosDict {
    return this.pageDict;
  }

  get ref(): PdfCosRef {
    return this.pageRef;
  }

  getDisplayList(): PdfDisplayList {
    return this.evaluateDisplayList();
  }

  get width(): number {
    return this.getSize().width;
  }

  get height(): number {
    return this.getSize().height;
  }

  getSize(): { width: number; height: number } {
    const mb = this.resolveInheritedArray("MediaBox");
    if (mb && mb.items.length >= 4) {
      const x0 = this.cosDoc.resolve(mb.items[0]);
      const y0 = this.cosDoc.resolve(mb.items[1]);
      const x1 = this.cosDoc.resolve(mb.items[2]);
      const y1 = this.cosDoc.resolve(mb.items[3]);
      if (
        x0?.kind === "number" &&
        y0?.kind === "number" &&
        x1?.kind === "number" &&
        y1?.kind === "number"
      ) {
        return { width: Math.abs(x1.value - x0.value), height: Math.abs(y1.value - y0.value) };
      }
    }
    return { width: 612, height: 792 };
  }

  setSize(width: number, height: number): void {
    dictSet(
      this.pageDict,
      "MediaBox",
      cosArray([cosNumber(0), cosNumber(0), cosNumber(width), cosNumber(height)])
    );
  }

  private resolveBox(key: string): [number, number, number, number] {
    const arr = key === "MediaBox" || key === "CropBox"
      ? this.resolveInheritedArray(key)
      : this.cosDoc.resolveArray(dictGet(this.pageDict, key));
    if (arr && arr.items.length >= 4) {
      const n0 = this.cosDoc.resolve(arr.items[0]);
      const n1 = this.cosDoc.resolve(arr.items[1]);
      const n2 = this.cosDoc.resolve(arr.items[2]);
      const n3 = this.cosDoc.resolve(arr.items[3]);
      if (
        n0?.kind === "number" &&
        n1?.kind === "number" &&
        n2?.kind === "number" &&
        n3?.kind === "number"
      ) {
        return [n0.value, n1.value, n2.value, n3.value];
      }
    }
    if (key === "MediaBox") return [0, 0, 612, 792];
    return key === "CropBox" ? this.getMediaBox() : this.getCropBox();
  }

  getMediaBox(): [number, number, number, number] {
    return this.resolveBox("MediaBox");
  }

  getCropBox(): [number, number, number, number] {
    return this.resolveBox("CropBox");
  }

  setCropBox(x0: number, y0: number, x1: number, y1: number): void {
    dictSet(
      this.pageDict,
      "CropBox",
      cosArray([cosNumber(x0), cosNumber(y0), cosNumber(x1), cosNumber(y1)])
    );
  }

  getBleedBox(): [number, number, number, number] {
    return this.resolveBox("BleedBox");
  }

  getTrimBox(): [number, number, number, number] {
    return this.resolveBox("TrimBox");
  }

  getArtBox(): [number, number, number, number] {
    return this.resolveBox("ArtBox");
  }

  getRotation(): 0 | 90 | 180 | 270 {
    const rotNode = this.resolveInheritedNode("Rotate");
    if (rotNode?.kind === "number") {
      const norm = ((rotNode.value % 360) + 360) % 360;
      if (norm === 90 || norm === 180 || norm === 270) return norm;
    }
    return 0;
  }

  setRotation(degrees: 0 | 90 | 180 | 270): void {
    dictSet(this.pageDict, "Rotate", cosNumber(degrees));
  }

  scaleContent(xFactor: number, yFactor: number): void {
    const ast = [...this.getContentAst()];
    this.isolatedInitialStream = true;
    this.writeContentAst([
      {
        kind: "graphics-group",
        ops: [
          {
            kind: "state-op",
            operator: "cm",
            operands: [
              cosNumber(xFactor),
              cosNumber(0),
              cosNumber(0),
              cosNumber(yFactor),
              cosNumber(0),
              cosNumber(0),
            ],
          },
          ...ast,
        ],
      },
    ]);
  }

  scaleAnnotations(xFactor: number, yFactor: number): void {
    const annotsArr = this.cosDoc.resolveArray(dictGet(this.pageDict, "Annots"));
    if (!annotsArr) return;
    const coordinates = (node: PdfCosNode, group = 2): PdfCosNode => {
      const array = this.cosDoc.resolveArray(node);
      if (!array || array.items.length % group) return node;
      for (const item of array.items) {
        if (this.cosDoc.resolve(item)?.kind !== "number") return node;
      }
      this.cosDoc.memory?.retain(64 + array.items.length * 192);
      return cosArray(array.items.map((item, index) => {
        const value = this.cosDoc.resolve(item)!;
        return value.kind === "number" ? cosNumber(value.value * (index % 2 ? yFactor : xFactor)) : item;
      }));
    };
    for (const item of annotsArr.items) {
      const annotDict = this.cosDoc.resolveDict(item);
      if (!annotDict) continue;
      scaleAnnotationStyles(this.cosDoc, annotDict, xFactor, yFactor);
      const rectArr = this.cosDoc.resolveArray(dictGet(annotDict, "Rect"));
      if (rectArr && rectArr.items.length >= 4) {
        const n0 = this.cosDoc.resolve(rectArr.items[0]);
        const n1 = this.cosDoc.resolve(rectArr.items[1]);
        const n2 = this.cosDoc.resolve(rectArr.items[2]);
        const n3 = this.cosDoc.resolve(rectArr.items[3]);
        if (
          n0?.kind === "number" &&
          n1?.kind === "number" &&
          n2?.kind === "number" &&
          n3?.kind === "number"
        ) {
          dictSet(
            annotDict,
            "Rect",
            cosArray([
              cosNumber(n0.value * xFactor),
              cosNumber(n1.value * yFactor),
              cosNumber(n2.value * xFactor),
              cosNumber(n3.value * yFactor),
            ])
          );
        }
      }
      for (const key of ["QuadPoints", "L", "Vertices"]) {
        const node = dictGet(annotDict, key);
        if (node) dictSet(annotDict, key, coordinates(node, key === "QuadPoints" ? 8 : key === "L" ? 4 : 2));
      }
      const ink = this.cosDoc.resolveArray(dictGet(annotDict, "InkList"));
      if (ink) {
        this.cosDoc.memory?.retain(64 + ink.items.length * 16);
        dictSet(annotDict, "InkList", cosArray(ink.items.map(stroke => coordinates(stroke))));
      }
    }
  }

  scale(xFactor: number, yFactor: number): void {
    // Resolve fallbacks before changing MediaBox or an inherited CropBox.
    const boxes = ["MediaBox", "CropBox", "BleedBox", "TrimBox", "ArtBox"].map(key => ({ key, box: this.resolveBox(key) }));
    for (const { key, box } of boxes) {
      dictSet(this.pageDict, key, cosArray(box.map((value, index) => cosNumber(value * (index % 2 ? yFactor : xFactor)))));
    }
    this.scaleContent(xFactor, yFactor);
    this.scaleAnnotations(xFactor, yFactor);
    scalePageDestinations(this.cosDoc, this.pageRef, xFactor, yFactor);
  }

  private resolveInheritedNode(key: string) {
    let cur: PdfCosDict | undefined = this.pageDict;
    const visited = new Set< PdfCosDict>();
    while (cur && !visited.has(cur)) {
      visited.add(cur);
      const val = dictGet(cur, key);
      if (val) return this.cosDoc.resolve(val);
      cur = this.cosDoc.resolveDict(dictGet(cur, "Parent"));
    }
    return undefined;
  }

  private resolveInheritedArray(key: string) {
    const node = this.resolveInheritedNode(key);
    return node?.kind === "array" ? node : undefined;
  }

  /** Preserve the four inheritable page attributes before changing /Parent. */
  materializeInheritedAttributes(): void {
    this.getResourcesDict();
    for (const key of ["MediaBox", "CropBox", "Rotate"]) {
      if (dictGet(this.pageDict, key)) continue;
      const value = this.resolveInheritedNode(key);
      if (value) dictSet(this.pageDict, key, value);
    }
  }

  getResourcesDict(): PdfCosDict {
    let res = this.cosDoc.resolveDict(dictGet(this.pageDict, "Resources"));
    if (!res) {
      const inherited = this.resolveInheritedNode("Resources");
      if (inherited?.kind === "dict") {
        const clonedEntries = inherited.entries.map(entry => {
          const subDict = this.cosDoc.resolveDict(entry.value);
          if (subDict) {
            return {
              key: { ...entry.key },
              value: cosDict(
                Object.fromEntries(subDict.entries.map(se => [se.key.decoded, se.value]))
              ),
            };
          }
          return { key: { ...entry.key }, value: entry.value };
        });
        res = { kind: "dict", entries: clonedEntries };
      } else {
        res = cosDict({});
      }
      dictSet(this.pageDict, "Resources", res);
    }
    return res;
  }

  ensureStandardFontResource(fontName: Standard14FontName): string {
    const res = this.getResourcesDict();
    let fontDict = this.cosDoc.resolveDict(dictGet(res, "Font"));
    if (!fontDict) {
      fontDict = cosDict({});
      dictSet(res, "Font", fontDict);
    }
    for (const entry of fontDict.entries) {
      const fObj = this.cosDoc.resolveDict(entry.value);
      const bf = fObj ? this.cosDoc.resolve(dictGet(fObj, "BaseFont")) : undefined;
      if (bf?.kind === "name" && bf.decoded === fontName) {
        return entry.key.decoded;
      }
    }
    let key = `F${this.fontResourceCounter++}`;
    while (dictGet(fontDict, key)) {
      key = `F${this.fontResourceCounter++}`;
    }
    const fRef = this.cosDoc.allocateObject(createStandard14FontDict(fontName));
    dictSet(fontDict, key, fRef);
    return key;
  }

  ensureTrueTypeFontResource(font: ParsedTrueTypeFont, usedGlyphs: ReadonlyMap<number, string>): string {
    const res = this.getResourcesDict();
    let fontDict = this.cosDoc.resolveDict(dictGet(res, "Font"));
    if (!fontDict) {
      fontDict = cosDict({});
      dictSet(res, "Font", fontDict);
    }
    const fRef = embedTrueTypeFontInCos(this.cosDoc, font, usedGlyphs);
    for (const entry of fontDict.entries) {
      if (entry.value.kind === "ref" && entry.value.objectNumber === fRef.objectNumber &&
          entry.value.generationNumber === fRef.generationNumber) return entry.key.decoded;
    }
    let key = `FT${this.fontResourceCounter++}`;
    while (dictGet(fontDict, key)) {
      key = `FT${this.fontResourceCounter++}`;
    }
    dictSet(fontDict, key, fRef);
    return key;
  }

  ensureXObjectResource(xobjectRef: PdfCosRef): string {
    const res = this.getResourcesDict();
    let xobjDict = this.cosDoc.resolveDict(dictGet(res, "XObject"));
    if (!xobjDict) {
      xobjDict = cosDict({});
      dictSet(res, "XObject", xobjDict);
    }
    let key = `Im${this.xobjectResourceCounter++}`;
    while (dictGet(xobjDict, key)) {
      key = `Im${this.xobjectResourceCounter++}`;
    }
    dictSet(xobjDict, key, xobjectRef);
    return key;
  }

  getContentAst(): PdfContentNode[] {
    const currentContents = dictGet(this.pageDict, "Contents");
    if (this.cachedContentAst && this.cachedContentsNode === currentContents) {
      return this.cachedContentAst;
    }
    const merged = this.getRawContentStream();
    this.cachedContentAst = parseContentStream(merged, this.cosDoc.memory);
    this.cachedContentsNode = currentContents;
    return this.cachedContentAst;
  }

  getRawContentStream(): Uint8Array {
    const contentsNode = this.cosDoc.resolve(dictGet(this.pageDict, "Contents"));
    const chunks: Uint8Array[] = [];
    if (contentsNode?.kind === "stream") {
      chunks.push(this.cosDoc.decodeStream(contentsNode));
    } else if (contentsNode?.kind === "array") {
      for (const item of contentsNode.items) {
        const stm = this.cosDoc.resolve(item);
        if (stm?.kind === "stream") {
          chunks.push(this.cosDoc.decodeStream(stm));
          chunks.push(new TextEncoder().encode("\n"));
        }
      }
    }
    const totalLen = chunks.reduce((s, c) => s + c.length, 0);
    this.cosDoc.memory?.retain(totalLen);
    const merged = new Uint8Array(totalLen);
    let offset = 0;
    for (const c of chunks) {
      merged.set(c, offset);
      offset += c.length;
    }
    return merged;
  }

  setRawContentStream(bytesOrText: Uint8Array | string, compress = true): void {
    if (typeof bytesOrText === "string") this.cosDoc.memory?.retain(bytesOrText.length * 4);
    const bytes = typeof bytesOrText === "string" ? new TextEncoder().encode(bytesOrText) : bytesOrText;
    this.cachedContentAst = parseContentStream(bytes, this.cosDoc.memory);
    this.isolatedInitialStream = false;
    const stm = cosStream(bytes, { compress, memory: this.cosDoc.memory });
    this.replaceContentStream(stm);
    this.cachedContentsNode = dictGet(this.pageDict, "Contents");
  }

  private getIsolatedContentAst(): PdfContentNode[] {
    const ast = this.getContentAst();
    if (!this.isolatedInitialStream && ast.length > 0) {
      const pending = [...ast];
      while (pending.length > 0) {
        const node = pending.pop()!;
        if (node.kind === "marked-content") pending.push(...node.children);
        else if (node.kind !== "graphics-group") {
          this.cachedContentAst = [{ kind: "graphics-group", ops: [...ast] }];
          this.isolatedInitialStream = true;
          return this.cachedContentAst;
        }
      }
    }
    this.isolatedInitialStream = true;
    return ast;
  }

  setContentAst(nodes: PdfContentNode[], compress = true): void {
    this.isolatedInitialStream = false;
    this.writeContentAst(nodes, compress);
  }

  // Drawing and scaling already isolate their content; preserve that state.
  private writeContentAst(nodes: PdfContentNode[], compress = true): void {
    this.cachedContentAst = [...nodes];
    const bytes = serializeContentAst(this.cachedContentAst, this.cosDoc.memory);
    const streamObj = cosStream(bytes, { compress, memory: this.cosDoc.memory });
    this.replaceContentStream(streamObj);
    this.cachedContentsNode = dictGet(this.pageDict, "Contents");
  }

  private replaceContentStream(stream: PdfCosStream): void {
    const contents = dictGet(this.pageDict, "Contents");
    if (contents?.kind === "ref") {
      // Copies and content arrays may reference the same stream. Reuse an
      // unshared object so repeated drawing does not retain every old version.
      let references = 0;
      const pending = [...this.cosDoc.objects.values()].map(object => object.value);
      const visited = new Set<PdfCosNode>();
      while (pending.length > 0 && references < 2) {
        const node = pending.pop()!;
        if (node.kind === "ref") {
          if (node.objectNumber === contents.objectNumber && node.generationNumber === contents.generationNumber) references++;
        } else if (!visited.has(node)) {
          visited.add(node);
          if (node.kind === "array") for (const item of node.items) pending.push(item);
          else if (node.kind === "dict") for (const entry of node.entries) pending.push(entry.value);
          else if (node.kind === "stream") pending.push(node.dict);
        }
      }
      if (references === 1) {
        this.cosDoc.setObject(contents.objectNumber, stream, contents.generationNumber);
        return;
      }
    }
    dictSet(this.pageDict, "Contents", this.cosDoc.allocateObject(stream));
  }

  drawText(text: string, options: DrawTextOptions): void {
    const size = options.size ?? options.fontSize ?? 12;
    const color = options.color ?? { r: 0, g: 0, b: 0 };

    let fontResKey: string;
    let tokenNode;
    if (options.font && typeof options.font === "object" && options.font.kind === "truetype" && options.font.truetype) {
      const { hexBytes, usedGlyphs } = options.font.truetype.encodeTextToCidHex(text);
      fontResKey = this.ensureTrueTypeFontResource(options.font.truetype, usedGlyphs);
      tokenNode = cosHexString(hexBytes);
    } else {
      const stdName: Standard14FontName =
        typeof options.font === "string"
          ? options.font
          : options.font?.standardName ?? options.fontName ?? "Helvetica";
      fontResKey = this.ensureStandardFontResource(stdName);
      tokenNode = cosString(encodeWinAnsiBytes(text));
    }

    const ast = this.getIsolatedContentAst();
    const rad = options.rotateRadians ?? 0;
    const cos = Math.cos(rad);
    const sin = Math.sin(rad);
    ast.push({
      kind: "graphics-group",
      ops: [
        {
          kind: "state-op",
          operator: "rg",
          operands: [cosNumber(color.r), cosNumber(color.g), cosNumber(color.b)],
        },
        {
          kind: "text-object",
          commands: [
            { kind: "font", fontName: fontResKey, size },
            { kind: "matrix", matrix: [cos, sin, -sin, cos, options.x, options.y] },
            { kind: "show-text", token: tokenNode },
          ],
        },
      ],
    });
    this.writeContentAst(ast);
  }

  drawRect(options: DrawRectOptions): void {
    const ast = this.getIsolatedContentAst();
    const ops: PdfContentNode[] = [];
    if (options.fill) {
      ops.push({
        kind: "state-op",
        operator: "rg",
        operands: [cosNumber(options.fill.r), cosNumber(options.fill.g), cosNumber(options.fill.b)],
      });
    }
    if (options.stroke) {
      ops.push({
        kind: "state-op",
        operator: "RG",
        operands: [cosNumber(options.stroke.r), cosNumber(options.stroke.g), cosNumber(options.stroke.b)],
      });
    }
    if (options.strokeWidth !== undefined) {
      ops.push({
        kind: "state-op",
        operator: "w",
        operands: [cosNumber(options.strokeWidth)],
      });
    }
    const paint = options.fill && options.stroke ? "B" : options.fill ? "f" : "S";
    ops.push({
      kind: "path-op",
      segments: [
        {
          kind: "rect",
          x: options.x,
          y: options.y,
          width: options.width,
          height: options.height,
        },
      ],
      paint,
    });
    ast.push({ kind: "graphics-group", ops });
    this.writeContentAst(ast);
  }

  drawLine(options: DrawLineOptions): void {
    const stroke = options.stroke ?? { r: 0, g: 0, b: 0 };
    const sw = options.strokeWidth ?? 1;
    this.drawPath(
      [
        { kind: "move", x: options.x1, y: options.y1 },
        { kind: "line", x: options.x2, y: options.y2 },
      ],
      { stroke, strokeWidth: sw }
    );
  }

  drawPath(segments: readonly PdfPathSegment[], options: DrawPathOptions = {}): void {
    const ast = this.getIsolatedContentAst();
    const ops: PdfContentNode[] = [];
    if (options.fill) {
      ops.push({
        kind: "state-op",
        operator: "rg",
        operands: [cosNumber(options.fill.r), cosNumber(options.fill.g), cosNumber(options.fill.b)],
      });
    }
    if (options.stroke) {
      ops.push({
        kind: "state-op",
        operator: "RG",
        operands: [cosNumber(options.stroke.r), cosNumber(options.stroke.g), cosNumber(options.stroke.b)],
      });
    }
    if (options.strokeWidth !== undefined) {
      ops.push({
        kind: "state-op",
        operator: "w",
        operands: [cosNumber(options.strokeWidth)],
      });
    }
    const evenOdd = options.fillRule === "evenodd";
    const paint =
      options.fill && options.stroke
        ? evenOdd
          ? "B*"
          : "B"
        : options.fill
          ? evenOdd
            ? "f*"
            : "f"
          : "S";
    ops.push({
      kind: "path-op",
      segments: [...segments],
      paint,
    });
    ast.push({ kind: "graphics-group", ops });
    this.writeContentAst(ast);
  }

  drawImage(
    image: PdfImageHandle | { readonly width: number; readonly height: number; readonly data: Uint8Array },
    options: DrawImageOptions
  ): void {
    let handle: PdfImageHandle;
    if ("xobjectRef" in image && image.xobjectRef) {
      handle = image;
    } else {
      const bmp = image as { readonly width: number; readonly height: number; readonly data: Uint8Array };
      // Keep failed image construction separate from the document's live arena.
      const memory = new PdfMemoryArena(this.cosDoc.memory?.budget);
      const refs: PdfCosRef[] = [];
      try {
        const pixelCount = bmp.width * bmp.height;
        let rgbBytes = bmp.data;
        let alphaBytes: Uint8Array | undefined;
        if (bmp.data.length === pixelCount * 4) {
          memory.retain(pixelCount * 4);
          rgbBytes = new Uint8Array(pixelCount * 3);
          alphaBytes = new Uint8Array(pixelCount);
          for (let i = 0; i < pixelCount; i++) {
            rgbBytes[i * 3] = bmp.data[i * 4]!;
            rgbBytes[i * 3 + 1] = bmp.data[i * 4 + 1]!;
            rgbBytes[i * 3 + 2] = bmp.data[i * 4 + 2]!;
            alphaBytes[i] = bmp.data[i * 4 + 3]!;
          }
        }
        const streamObj = cosStream(rgbBytes, {
          memory,
          dict: cosDict({
            Type: cosName("XObject"),
            Subtype: cosName("Image"),
            Width: cosNumber(bmp.width),
            Height: cosNumber(bmp.height),
            ColorSpace: cosName("DeviceRGB"),
            BitsPerComponent: cosNumber(8),
          }),
          compress: true,
        });
        if (alphaBytes) {
          const mask = cosStream(alphaBytes, {
            memory,
            dict: cosDict({
              Type: cosName("XObject"),
              Subtype: cosName("Image"),
              Width: cosNumber(bmp.width),
              Height: cosNumber(bmp.height),
              ColorSpace: cosName("DeviceGray"),
              BitsPerComponent: cosNumber(8),
            }),
            compress: true,
          });
          const maskRef = this.cosDoc.allocateObject(mask);
          refs.push(maskRef);
          dictSet(streamObj.dict, "SMask", maskRef);
        }
        const xobjectRef = this.cosDoc.allocateObject(streamObj);
        refs.push(xobjectRef);
        handle = { xobjectRef, width: bmp.width, height: bmp.height };
      } catch (error) {
        for (const ref of refs) this.cosDoc.objects.delete(ref.objectNumber);
        memory.close();
        throw error;
      }
    }
    const w = options.width ?? handle.width;
    const h = options.height ?? handle.height;
    const resKey = this.ensureXObjectResource(handle.xobjectRef);
    const ast = this.getIsolatedContentAst();
    ast.push({
      kind: "graphics-group",
      ops: [
        {
          kind: "state-op",
          operator: "cm",
          operands: [
            cosNumber(w),
            cosNumber(0),
            cosNumber(0),
            cosNumber(h),
            cosNumber(options.x),
            cosNumber(options.y),
          ],
        },
        { kind: "xobject", name: resKey },
      ],
    });
    this.writeContentAst(ast);
  }

  addLinkAnnotation(params: {
    readonly rect: readonly [number, number, number, number];
    readonly uri: string;
    readonly contents?: string | undefined;
  }): void {
    let annots = this.cosDoc.resolveArray(dictGet(this.pageDict, "Annots"));
    if (!annots) {
      annots = cosArray([]);
      dictSet(this.pageDict, "Annots", annots);
    }
    const annotDict = cosDict({
      Type: cosName("Annot"),
      Subtype: cosName("Link"),
      Rect: cosArray([
        cosNumber(params.rect[0]),
        cosNumber(params.rect[1]),
        cosNumber(params.rect[2]),
        cosNumber(params.rect[3]),
      ]),
      Border: cosArray([cosNumber(0), cosNumber(0), cosNumber(0)]),
      Contents: params.contents ? cosString(params.contents) : undefined,
      A: cosDict({
        Type: cosName("Action"),
        S: cosName("URI"),
        URI: cosString(params.uri),
      }),
    });
    annots.items.push(this.cosDoc.allocateObject(annotDict));
  }

  redact(
    regionsOrSingle:
      | readonly [number, number, number, number]
      | readonly (readonly [number, number, number, number])[],
    options?: RedactOptions
  ): void {
    const regions: readonly (readonly [number, number, number, number])[] =
      typeof regionsOrSingle[0] === "number"
        ? [regionsOrSingle as readonly [number, number, number, number]]
        : (regionsOrSingle as readonly (readonly [number, number, number, number])[]);
    if (regions.length === 0) return;
    const fontName = this.ensureStandardFontResource("Helvetica");
    const { width, height } = this.getSize();
    const originalNodes = this.getContentAst();
    const resources: PdfCosDict = { kind: "dict", entries: [...this.getResourcesDict().entries] };
    const redactedNodes = redactPageContentAst({
      pageIndex: this.index,
      width,
      height,
      nodes: originalNodes,
      regions,
      cosDoc: this.cosDoc,
      resourcesDict: resources,
      options: { ...options, fontName },
    });
    const replacement = this.cosDoc.allocateObject(cosStream(serializeContentAst(redactedNodes, this.cosDoc.memory), { compress: true, memory: this.cosDoc.memory }));
    dictSet(this.pageDict, "Contents", replacement);
    dictSet(this.pageDict, "Resources", resources);
    this.cachedContentAst = redactedNodes;
    this.cachedContentsNode = replacement;
    this.cosDoc.requiresFullRewrite = true;
  }

  evaluateDisplayList(options?: { readonly colorProfiles?: import("./content/icc-color.js").PdfColorProfiles | undefined; readonly useFreeType?: boolean | undefined; readonly overprint?: boolean | undefined; readonly hideAnnotations?: boolean | undefined; readonly skipImages?: boolean | undefined; readonly maxFormDepth?: number | undefined }): PdfDisplayList {
    const previousProfiles = this.cosDoc.colorProfiles;
    this.cosDoc.colorProfiles = options?.colorProfiles ?? previousProfiles;
    try {
    const { width, height } = this.getSize();
    const baseNodes: PdfContentNode[] = [{ kind: "graphics-group", ops: [...this.getContentAst()] }];
    const pageRes = this.getResourcesDict();
    const evalResourcesDict = cosDict({});
    const rotation = this.getRotation();
    const work = preparePageAppearanceSteps(this.pageDict, pageRes, evalResourcesDict, rotation, options?.hideAnnotations);
    let appearance: PdfContentNode[] = [];
    let step = work.next();
    while (!step.done) {
      const request = step.value;
      if (request.kind === "resolve" || request.kind === "catalog") {
        step = work.next(this.cosDoc.resolve(request.kind === "catalog" ? this.cosDoc.rootRef : request.node));
      } else if (request.kind === "dictionary-entry" || request.kind === "dictionary-value" || request.kind === "dictionary-merge" || request.kind === "array-reference" || request.kind === "array-item") throw new TypeError("Stored visibility requires asynchronous evaluation");
      else if (request.kind === "appearance-content") {
        appearance = parseContentStream(this.cosDoc.decodeStream(request.stream), this.cosDoc.memory);
        step = work.next(appearance.length > 0);
      } else {
        baseNodes.push(request.stream ? { kind: "graphics-group", ...(request.resources ? { resources: request.resources } : {}), ops: [...request.nodes, ...appearance] } : request.nodes[0]!);
        step = work.next();
      }
    }
    const mediaBox = this.getMediaBox(), cropBox = this.getCropBox();
    const unit = this.cosDoc.resolve(dictGet(this.pageDict, "UserUnit"));
    const originX = Math.min(mediaBox[0], mediaBox[2]), originY = Math.min(mediaBox[1], mediaBox[3]);
    return { ...evaluateContentStreamToDisplayList({
      pageIndex: this.index,
      width,
      height,
      origin: [originX, originY],
      rotation,
      nodes: baseNodes,
      cosDoc: this.cosDoc,
      colorProfiles: this.cosDoc.colorProfiles,
      overprint: options?.overprint,
      resourcesDict: evalResourcesDict,
      annotations: extractPageAnnotations(this.cosDoc, this.pageDict),
      skipImages: options?.skipImages,
      useFreeType: options?.useFreeType,
      maxFormDepth: options?.maxFormDepth,
    }), userUnit: unit?.kind === "number" && Number.isFinite(unit.value) && unit.value > 0 ? unit.value : 1, cropBox: [cropBox[0] - originX, cropBox[1] - originY, cropBox[2] - originX, cropBox[3] - originY] };
    } finally { this.cosDoc.colorProfiles = previousProfiles; }
  }

  extractPage(options?: ExtractTextOptions): PdfExtractedPage {
    const dl = this.evaluateDisplayList({ skipImages: true, maxFormDepth: options?.maxFormDepth });
    const extracted = extractPageFromDisplayList(dl, options);
    const tables = extractTablesFromDisplayList(dl);
    return {
      ...extracted,
      tables,
    };
  }

  extractText(options?: ExtractTextOptions): string {
    return formatExtractedPageText(this.extractPage(options), options);
  }

  extractTables(): PdfExtractedTable[] {
    return extractTablesFromDisplayList(this.evaluateDisplayList());
  }

  renderToBitmap(options?: RenderToPngOptions): RgbaBitmap {
    return renderDisplayListToBitmap(this.evaluateDisplayList(options), options);
  }

  renderToPng(options?: RenderToPngOptions): Uint8Array {
    return renderDisplayListToPng(this.evaluateDisplayList(options), options);
  }
}

export function createStandardFontHandle(standardName: Standard14FontName): PdfFontHandle {
  return {
    kind: "standard14",
    name: standardName,
    standardName,
    widthOfTextAtSize(text: string, size: number): number {
      return measureStandard14TextWidth(text, standardName, size);
    },
  };
}

export function createTrueTypeFontHandle(truetype: ParsedTrueTypeFont): PdfFontHandle {
  return {
    kind: "truetype",
    name: truetype.postScriptName,
    truetype,
    widthOfTextAtSize(text: string, size: number): number {
      return truetype.measureTextWidth(text, size);
    },
  };
}
