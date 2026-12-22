import { docxBidiParagraph } from "./docx-bidi.js";
import { decodeJpegToStorage } from "@poe-code/image-ast";
import { IntegerTable, type PagedStorage } from "@poe-code/safe-fs/storage";
import { formatPdfNumber } from "@poe-code/pdf-ast";
import { paintPptxGradient } from "./pptx-linear-gradient.js";
import { paintPptxGradientImage } from "./pptx-gradient-image.js";
import { renderSlideShadow } from "./retained-slide-shadow.js";
import { runKerning } from "./pptx-kerning.js";
import { docxFontFamilies, type DocxFontFamily } from "./docx-run-font.js";
import { docxFontAscent, docxFontDescent, docxFontStrike, pptxFontLineHeight } from "./docx-font-height.js";
import { docxRunWidth } from "./docx-run-size.js";
import { yieldTurn } from "safe-bash-contracts/yield";
import { RetainedOfficeBlocks } from "./retained-office-blocks.js";
import { RetainedPdf } from "./retained-pdf-storage.js";
import { retainPdfImage } from "./retained-pdf-image.js";
import type { SofficeSnapshot } from "./retained-input.js";

// PPTX shape dash lengths are multiples of the imported line width (unlike table borders).
export const pptxOutlinePatterns = [
  {preset: "solid", lengths: []},
  {preset: "dash", lengths: [4, 3]},
  {preset: "dot", lengths: [1, 3]},
  {preset: "dashDot", lengths: [4, 3, 1, 3]},
  {preset: "lgDash", lengths: [8, 3]},
  {preset: "lgDashDot", lengths: [8, 3, 1, 3]},
  {preset: "lgDashDotDot", lengths: [8, 3, 1, 3, 1, 3]},
  {preset: "sysDash", lengths: [3, 1]},
  {preset: "sysDot", lengths: [1, 1]},
  {preset: "sysDashDot", lengths: [3, 1, 1, 1]},
  {preset: "sysDashDotDot", lengths: [3, 1, 1, 1, 1, 1]}
] as const;

/** Fixed-width scalar records; all variable-length presentation state is backed. */
export class SlideRecords {
  private readonly index: IntegerTable;
  count = 0;
  constructor(private readonly storage: PagedStorage, private readonly fields: number) { this.index = new IntegerTable(storage); }
  async add(values: readonly number[]): Promise<void> {
    if (values.length !== this.fields) throw new Error("Invalid slide record");
    const bytes = new Uint8Array(this.fields * 8), view = new DataView(bytes.buffer);
    values.forEach((value, index) => view.setFloat64(index * 8, value));
    const position = this.storage.allocate(bytes.length); await this.storage.write(position, bytes);
    await this.index.set(BigInt(this.count++), BigInt(position));
  }
  async get(index: number): Promise<number[]> {
    const bytes = await this.storage.read(Number(await this.index.get(BigInt(index))), this.fields * 8), view = new DataView(bytes.buffer, bytes.byteOffset, bytes.length);
    return Array.from({length: this.fields}, (_, field) => view.getFloat64(field * 8));
  }
}
export class RetainedSlide {
  // Sorted absolute byte ranges in retained paragraph text: start, length, RGB.
  readonly colors: SlideRecords;
  readonly background: SlideRecords;
  readonly paragraphs: SlideRecords;
  readonly runs: SlideRecords;
  readonly boxes: SlideRecords;
  readonly gradients: SlideRecords;
  readonly gradientStops: SlideRecords;
  readonly images: SlideRecords;
  readonly tables: SlideRecords;
  readonly rowHeights: SlideRecords;
  readonly columnWidths: SlideRecords;
  readonly cells: RetainedOfficeBlocks;
  readonly cellParagraphs: SlideRecords;
  readonly cellLayouts: SlideRecords;
  readonly cellFills: SlideRecords;
  readonly cellBorders: SlideRecords;
  readonly cellSpans: SlideRecords;
  constructor(storage: PagedStorage, signal: AbortSignal) {
    this.gradients = new SlideRecords(storage, 18);
    this.gradientStops = new SlideRecords(storage, 3);
    this.colors = new SlideRecords(storage, 3);
    this.background = new SlideRecords(storage, 6);
    this.runs = new SlideRecords(storage, 11);
    this.paragraphs = new SlideRecords(storage, 6); this.boxes = new SlideRecords(storage, 26);
    this.images = new SlideRecords(storage, 13); this.tables = new SlideRecords(storage, 10);
    this.rowHeights = new SlideRecords(storage, 1);
    this.columnWidths = new SlideRecords(storage, 1);
    this.cellParagraphs = new SlideRecords(storage, 6);
    this.cellLayouts = new SlideRecords(storage, 9);
    this.cellFills = new SlideRecords(storage, 1);
    this.cellBorders = new SlideRecords(storage, 12);
    this.cellSpans = new SlideRecords(storage, 1);
    this.cells = new RetainedOfficeBlocks(storage, signal);
  }
}

export async function renderRetainedSlide(pdf: RetainedPdf, storage: PagedStorage, slide: RetainedSlide, signal: AbortSignal, pageHeight: number): Promise<void> {
  const encoder = new TextEncoder();
  async function* read(position: number, size: number) {
    for (let offset = 0; offset < size; offset += 16384) { signal.throwIfAborted(); yield new Uint8Array(await storage.read(position + offset, Math.min(16384, size - offset))); }
  }
  async function* painted(position: number, size: number): AsyncGenerator<{bytes: Uint8Array; color?: string}> {
    // Wrapping may split a run or join differently colored runs into one word.
    let low=0,high=slide.colors.count;
    while(low<high){const mid=Math.floor((low+high)/2),[start,length]=await slide.colors.get(mid);if(start!+length!<=position)low=mid+1;else high=mid;}
    const end=position+size;
    while(position<end){
      const record=low<slide.colors.count?await slide.colors.get(low):undefined;
      const [start,length,rgb]=record??[end,0,0];
      const colored=position>=start!,stop=Math.min(end,colored?start!+length!:start!);
      const color=colored?[16,8,0].map(shift=>formatPdfNumber((rgb!>>shift&255)/255)).join(' '):undefined;
      for await(const bytes of read(position,stop-position))yield color===undefined?{bytes}:{bytes,color};
      position=stop;if(colored)low++;
    }
  }
  const text = async (chunks: AsyncIterable<Uint8Array | {bytes: Uint8Array; color?: string}>, x: number, y: number, size: number, heading: boolean, color: string, italic = false, family?: DocxFontFamily, underlineWidth = 0, strikeWidth = 0) => {
    await pdf.append(`q\n${color} rg\nBT\n/${heading ? "Heading" : "Body"} ${formatPdfNumber(size)} Tf\n1 0 0 1 ${formatPdfNumber(x!)} ${formatPdfNumber(y)} Tm\n`);
    const decoder = new TextDecoder("utf-8", {ignoreBOM: true});
    let previous = "", paint = color;
    const draw = async (value: string) => {
      if (family !== undefined && family !== "Carlito" && family !== "Helvetica") { await pdf.text(value, heading, size, italic, family); return; }
      let run = "";
      for (const character of value) {
        const kern = runKerning(previous, character, heading, italic, family);
        if (kern) {
          if (run) await pdf.text(run, heading, size, italic, family);
          await pdf.append(`[${formatPdfNumber(-kern * 1000)}] TJ\n`);
          run = "";
        }
        run += character; previous = character;
      }
      if (run) await pdf.text(run, heading, size, italic, family);
    };
    for await (const chunk of chunks) {
      const bytes=chunk instanceof Uint8Array?chunk:chunk.bytes;
      paint = chunk instanceof Uint8Array ? color : chunk.color ?? color;
      await pdf.append(`${paint} rg\n`);
      const value = decoder.decode(bytes, {stream: true});
      if (value) await draw(value);
    }
    const tail = decoder.decode(); if (tail) await draw(tail);
    await pdf.append("ET\nQ\n");
    if (underlineWidth) {
      // Single underline metrics in em, matching LibreOffice's Arial rendering.
      // Each decorated layout piece belongs to one run, with one text color.
      const underlineY = y - size * 0.112;
      await pdf.append(`q\n${paint} RG\n${formatPdfNumber(size * 0.055)} w\n${formatPdfNumber(x)} ${formatPdfNumber(underlineY)} m\n${formatPdfNumber(x + underlineWidth)} ${formatPdfNumber(underlineY)} l\nS\nQ\n`);
    }
    if (strikeWidth) {
      const strike = docxFontStrike(size, heading, italic, family), baseline = y + strike.offset;
      await pdf.append(`q\n${paint} RG\n${formatPdfNumber(strike.width)} w\n${formatPdfNumber(x)} ${formatPdfNumber(baseline)} m\n${formatPdfNumber(x + strikeWidth)} ${formatPdfNumber(baseline)} l\nS\nQ\n`);
    }
  };
  const wrap = async (span: SofficeSnapshot, maximum: number, x: number, startY: number, size: number, lineHeight: number, clip: boolean) => {
    const words = new SlideRecords(storage, 3), decoder = new TextDecoder("utf-8", {ignoreBOM:true});
    let position = 0, start = 0, bytes = 0, units = 0;
    const finish = async () => {if (bytes) await words.add([start,bytes,units]); bytes = 0; units = 0;};
    const scan = async (value: string) => { for (const char of value) {const length=encoder.encode(char).length;if (!char.trim()) await finish();else {if (!bytes)start=position;bytes+=length;units+=char.length;}position+=length;} };
    for await (const chunk of read(span.position,span.size)) {await scan(decoder.decode(chunk,{stream:true}));await yieldTurn(signal);}await scan(decoder.decode());await finish();
    let first=0,y=startY;
    do {
      let end=first,length=0;
      while(end<words.count){const next=(await words.get(end))[2]!;if(end>first&&length+1+next>maximum)break;length+=(end>first?1:0)+next;end++;}
      async function* chunks(){for(let word=first;word<end;word++){if(word>first)yield Uint8Array.of(32);const [offset,size]=await words.get(word);yield* painted(span.position+offset!,size!);}}
      if(!clip||y>=14){await text(chunks(),x,y,size,false,"0 0 0");y-=lineHeight;}
      first=end;await yieldTurn(signal);
    }while(first<words.count);
    return y;
  };
  // Keep words and their differently sized pieces in the caller's paged storage.
  const layout = async (paragraph: number, fallback: number, maximum: number, heading = false, paragraphs = slide.paragraphs) => {
    const pieces = new SlideRecords(storage, 12), words = new SlideRecords(storage, 5), lines = new SlideRecords(storage, 4);
    const [position, length, first, count, alignment, spacing] = await paragraphs.get(paragraph);
    const paragraphPosition = position!;
    const bidi = await docxBidiParagraph(() => read(position!, length!), async function* () {
      for (let run = first!; run < first! + count!; run++) {
        const [start, length, size, family, bold, italic, underline, strike, baseline] = await slide.runs.get(run);
        const runSize = size || fallback, rise = runSize * baseline! / 100000;
        let offset = start! - position!;
        for await (const chunk of painted(start!, length!)) {
          const color = chunk.color?.split(" ").map(value => Math.round(Number(value) * 255).toString(16).padStart(2, "0")).join("");
          yield {start: offset, length: chunk.bytes.length, size: baseline ? runSize * 0.58 : runSize,
            bold: bold! < 0 ? heading : !!bold, italic: !!italic, fontFamily: docxFontFamilies[family!],
            baselineRise: rise, underline: underline ? 1 : undefined, strike: !!strike,
            ...(color ? {color} : {})};
          offset += chunk.bytes.length;
        }
      }
    }, heading, signal, "ltr", {size: fallback});
    let wordFirst = 0, wordWidth = 0, wordSize = 0, wordKind = -1;
    const finishWord = async () => {
      if (pieces.count > wordFirst) await words.add([wordFirst, pieces.count - wordFirst, wordWidth, wordSize, wordKind]);
      wordFirst = pieces.count; wordWidth = 0; wordSize = 0;
    };
    const retain = async (position: number, length: number, size: number, family = 0, bold = Number(heading), italic = 0, underline = 0, strike = 0, baseline = 0, uriPosition = 0, uriSize = 0) => {
      // DrawingML escapement uses the original em size; only glyphs and advances shrink.
      const lineSize = size, rise = size * baseline / 100000;
      if (baseline) size *= 0.58;
      const decoder = new TextDecoder("utf-8", {ignoreBOM: true});
      let offset = 0, start = 0, bytes = 0, width = 0, previous = "";
      const flush = async () => {
        if (bytes) {
          await pieces.add([position + start, bytes, size, width, family, bold, italic, underline, strike, rise, uriPosition, uriSize]);
          wordWidth += width; wordSize = Math.max(wordSize, lineSize);
        }
        bytes = 0; width = 0; previous = "";
      };
      const scan = async (value: string) => {
        for (const char of value) {
          const kind = char === "\n" ? 2 : char.trim() ? 0 : 1;
          if (kind !== wordKind || kind === 2) { await flush(); await finishWord(); wordKind = kind; }
          if (!bytes) start = offset;
          const length = encoder.encode(char).length;
          bytes += length; offset += length;
          if (kind !== 2) {
            if (bidi) width += bidi.widthAt(position + offset - length - paragraphPosition);
            else {
              width += docxRunWidth(char, size, !!bold, !!italic, docxFontFamilies[family]);
              width += (family === 0 || docxFontFamilies[family] === "Carlito" ? runKerning(previous, char, !!bold, !!italic, docxFontFamilies[family]) : 0) * size;
            }
            previous = char;
          }
        }
      };
      for await (const chunk of read(position, length)) { await scan(decoder.decode(chunk, {stream: true})); await yieldTurn(signal); }
      await scan(decoder.decode()); await flush();
    };
    if (count) for (let run = first!; run < first! + count; run++) {
      const [position, length, size, family, bold, italic, underline, strike, baseline, uriPosition, uriSize] = await slide.runs.get(run);
      // Table cells retain authored sizes, families and effective bold.
      if (paragraphs === slide.cellParagraphs) await retain(position!, length!, size || fallback, family!, Number(bold! > 0));
      else await retain(position!, length!, size || fallback, family!, bold! < 0 ? Number(heading) : bold!, italic!, underline!, strike!, baseline!, uriPosition!, uriSize!);
    }
    else await retain(position!, length!, fallback);
    await finishWord();
    let lineFirst = 0, lineEnd = 0, lineWidth = 0, lineSize = 0, spaces = 0, spaceSize = 0;
    const finishLine = async () => {
      await lines.add([lineFirst, lineEnd, lineWidth, lineSize || fallback]);
      lineWidth = 0; lineSize = 0; spaces = 0; spaceSize = 0;
    };
    for (let word = 0; word < words.count; word++) {
      const [first, count, width, size, kind] = await words.get(word);
      if (kind === 2) { await finishLine(); lineFirst = first! + count!; lineEnd = lineFirst; }
      else if (kind === 1) { if (lineEnd > lineFirst) { spaces += width!; spaceSize = Math.max(spaceSize, size!); } }
      else {
        if (lineEnd > lineFirst && lineWidth + spaces + width! > maximum) {
          await finishLine(); lineFirst = first!; lineEnd = lineFirst;
        }
        if (lineEnd === lineFirst) lineFirst = first!;
        lineEnd = first! + count!; lineWidth += spaces + width!; lineSize = Math.max(lineSize, spaceSize, size!);
        spaces = 0; spaceSize = 0;
      }
      await yieldTurn(signal);
    }
    await finishLine();
    return {pieces, lines, alignment: alignment!, spacing: spacing!, bidi, position: paragraphPosition};
  };
  const paint = async (content: Awaited<ReturnType<typeof layout>>, x: number, y: number, width = 0, transform?: readonly number[], color = "0 0 0") => {
    const {pieces, lines} = content;
    for (let line = 0; line < lines.count; line++) {
      const [first, end, lineWidth, size] = await lines.get(line);
      let left = x + (width - lineWidth!) * content.alignment;
      if (content.bidi && end! > first!) {
        const [start] = await pieces.get(first!), [last, length] = await pieces.get(end! - 1);
        await pdf.shapedLine(content.bidi.line(start! - content.position, last! + length! - content.position), left, y);
      }
      for (let piece = first!; piece < end!; piece++) {
        const [position, length, fontSize, width, family, bold, italic, underline, strike, rise, uriPosition, uriSize] = await pieces.get(piece);
        if (!content.bidi) await text(painted(position!, length!), left, y + rise!, fontSize!, !!bold, color, !!italic, docxFontFamilies[family!], underline ? width! : 0, strike ? width! : 0);
        if (uriSize) {
          const bottom = y + rise! - fontSize! * 0.25, top = y + rise! + fontSize!;
          const corners = [[left,bottom],[left+width!,bottom],[left,top],[left+width!,top]].map(([x,y]) =>
            transform ? [transform[0]! * x! + transform[2]! * y! + transform[4]!, transform[1]! * x! + transform[3]! * y! + transform[5]!] : [x!,y!]);
          await pdf.link({position: uriPosition!, size: uriSize}, [Math.min(...corners.map(p => p[0]!)), Math.min(...corners.map(p => p[1]!)), Math.max(...corners.map(p => p[0]!)), Math.max(...corners.map(p => p[1]!))]);
        }
        left += width!;
      }
      const nextSize = line + 1 < lines.count ? (await lines.get(line + 1))[3]! : size!;
      // Fixed boxes keep Impress's font-independent descent (one fifth of the em).
      // A different font size changes the baseline inside the box, not its height.
      y -= content.spacing >= 0 ? content.spacing + (size! - nextSize) / 5 : Math.max(size!, nextSize) * 1.35;
      await yieldTurn(signal);
    }
    return y;
  };
  for (let index=0;index<slide.background.count;index++) {
    const [position,size,x,y,width,fontSize]=await slide.background.get(index);
    await wrap({position:position!,size:size!},Math.max(1,Math.floor(width!/(fontSize!*0.52))),x!,y!,fontSize!,fontSize!*1.35,false);
  }
  if (slide.paragraphs.count && (!slide.boxes.count || (await slide.boxes.get(0))[0] !== 0)) {
    await paint(await layout(0,22,Infinity,true),40,pageHeight-40);
  }
  for(let index=0;index<slide.images.count;index++){
    const [position,size,x,y,width,height,rotation,left,top,right,bottom,flipH,flipV]=await slide.images.get(index), image=await retainPdfImage(storage,{position:position!,size:size!,width:width!,height:height!},signal);
    if(!image)throw new Error("Invalid PPTX image");
    if(image.jpeg)await decodeJpegToStorage({size:size!,read:(offset,length)=>storage.read(position!+offset,length)},storage,signal);
    await pdf.image(image,{x:x!+(flipH?width!:0),y:y!+(flipV?height!:0),width:flipH?-width!:width!,height:flipV?-height!:height!,rotation:rotation!},[left!,top!,right!,bottom!]);
  }
  let nextGradient = 0;
  if(slide.boxes.count){
    for(let index=0;index<slide.boxes.count;index++){
      const [first,count,x,topY,width,height,fontSize,rotation,leftInset,topInset,rightInset,wrapping,autoFit,fill,opacity,bottomInset,anchor,geometryKind,blur,stroke,strokeWidth,strokePattern,strokeOpacity,flipV,strokeJoin,miterLimit]=await slide.boxes.get(index);
      const candidate = nextGradient < slide.gradients.count ? await slide.gradients.get(nextGradient) : undefined;
      const gradient = candidate?.[0] === index ? candidate : undefined;
      if (gradient) nextGradient++;
      // Impress rounds outline transparency to percent, then its PDF metafile
      // path rounds to a gray byte and truncates back to percent. Keep the
      // authored alpha in slide storage; quantize only this PPTX paint boundary.
      const transparency = Math.round(100 - strokeOpacity! * 100);
      const outlineOpacity = (100 - Math.floor(Math.round(transparency * 255 / 100) * 100 / 255)) / 100;
      // DrawingML rotates clockwise about this shape's center, in slide space.
      const radians=rotation!*Math.PI/180,cos=Math.cos(radians),sin=Math.sin(radians),cx=x!+width!/2,cy=topY!-height!/2;
      await pdf.append(`q\n${[cos,-sin,sin,cos,cx-cos*cx-sin*cy,cy+sin*cx-cos*cy].map(formatPdfNumber).join(' ')} cm\n`);
      if (blur! > 0 && fill! >= 0 && opacity! > 0) {
        await renderSlideShadow(pdf, storage, signal, x!, topY!, width!, height!, geometryKind!, fill!, opacity!, blur!);
      } else if (gradient || (fill! >= 0 && opacity! > 0) || (stroke! >= 0 && strokeWidth! > 0 && outlineOpacity > 0)) {
        await pdf.append('q\n');
        if (opacity! < 1) await pdf.fillOpacity(opacity!);
        await pdf.append(`${[16,8,0].map(shift => formatPdfNumber((fill! >> shift & 255)/255)).join(' ')} rg\n`);
        const hasFill = fill! >= 0 && opacity! > 0, hasStroke = stroke! >= 0 && strokeWidth! > 0 && outlineOpacity > 0;
        if (hasStroke && outlineOpacity < 1) await pdf.strokeOpacity(outlineOpacity);
        if (hasStroke) await pdf.append(`${[16,8,0].map(shift => formatPdfNumber((stroke! >> shift & 255)/255)).join(' ')} RG\n${formatPdfNumber(strokeWidth!)} w\n${strokeJoin} j\n${formatPdfNumber(miterLimit!)} M\n`);
        if (hasStroke && strokePattern! > 0) {
          // DrawingML imports line widths in integer hundredths of a millimeter.
          // Resolve only relative dash metrics here; keep geometry and stroke paint exact.
          // A positive sub-metric hairline must not collapse to an all-zero dash array.
          const dashWidth = Math.round(strokeWidth! * 2540 / 72) * 72 / 2540 || strokeWidth!;
          const dash = pptxOutlinePatterns[strokePattern!]!.lengths.map(length => formatPdfNumber(length * dashWidth));
          await pdf.append(`[${dash.join(' ')}] 0 d\n`);
        }
        // PDF combined fill/stroke painting knocks the fill out beneath a translucent
        // stroke. Paint separately so the outline composites over the authored fill.
        for (const paint of gradient ? (hasStroke ? ['W n', 'S'] : ['W n']) : hasFill && hasStroke && outlineOpacity < 1 ? ['f', 'S'] : [hasFill ? (hasStroke ? 'B' : 'f') : 'S']) {
          if (paint === 'W n') await pdf.append('q\n');
          if (geometryKind === 1) {
            // Four cubic Bezier arcs on a unit circle, scaled to the authored bounds.
            const k = 4 * (Math.sqrt(2) - 1) / 3;
            await pdf.append(`${formatPdfNumber(cx+width!/2)} ${formatPdfNumber(cy)} m\n`);
            for (const arc of [[1,k,k,1,0,1],[-k,1,-1,k,-1,0],[-1,-k,-k,-1,0,-1],[k,-1,1,-k,1,0]])
              await pdf.append(`${arc.map((value, index) => formatPdfNumber(index%2 ? cy+value*height!/2 : cx+value*width!/2)).join(' ')} c\n`);
            await pdf.append(`h ${paint}\n`);
          } else if (geometryKind === 3) {
            // DrawingML's default roundRect radius is one sixth of the shorter side.
            const radius = Math.min(width!, height!) / 6, k = radius * 4 * (Math.sqrt(2) - 1) / 3;
            const l = x!, r = x! + width!, t = topY!, b = topY! - height!;
            await pdf.append(`${[l + radius,b].map(formatPdfNumber).join(' ')} m\n`);
            for (const [line, arc] of [
              [[r-radius,b], [r-radius+k,b,r,b+radius-k,r,b+radius]],
              [[r,t-radius], [r,t-radius+k,r-radius+k,t,r-radius,t]],
              [[l+radius,t], [l+radius-k,t,l,t-radius+k,l,t-radius]],
              [[l,b+radius], [l,b+radius-k,l+radius-k,b,l+radius,b]]
            ]) {
              await pdf.append(`${line!.map(formatPdfNumber).join(' ')} l\n${arc!.map(formatPdfNumber).join(' ')} c\n`);
            }
            await pdf.append(`h ${paint}\n`);
          } else if (geometryKind === 5) {
            // DrawingML's default five-point star has inner radius 0.381966.
            for (let point = 0; point < 10; point++) {
              const angle = point * Math.PI / 5 - Math.PI / 2, radius = point % 2 ? 0.38196601125 : 1;
              const px = cx + Math.cos(angle) * radius * width! / (2 * Math.cos(Math.PI / 10));
              const py = topY! - (1 + Math.sin(angle) * radius) * height! / (1 + Math.cos(Math.PI / 5));
              await pdf.append(`${[px,py].map(formatPdfNumber).join(' ')} ${point ? 'l' : 'm'}\n`);
            }
            await pdf.append(`h ${paint}\n`);
          } else if (geometryKind === 4) {
            await pdf.append(`${[x!,cy].map(formatPdfNumber).join(' ')} m\n${[cx,topY!].map(formatPdfNumber).join(' ')} l\n${[x!+width!,cy].map(formatPdfNumber).join(' ')} l\n${[cx,topY!-height!].map(formatPdfNumber).join(' ')} l\nh ${paint}\n`);
          } else if (geometryKind === 2) {
            await pdf.append(`${[x!,topY!-height!].map(formatPdfNumber).join(' ')} m\n${[cx,topY!].map(formatPdfNumber).join(' ')} l\n${[x!+width!,topY!-height!].map(formatPdfNumber).join(' ')} l\nh ${paint}\n`);
          } else if (hasStroke && strokePattern! > 0) {
            // Vertical reflection starts at the top midpoint and travels right.
            // Horizontal reflection alone retains the ordinary rectangle contour.
            const points = flipV
              ? [[cx,topY!],[x!+width!,topY!],[x!+width!,topY!-height!],[x!,topY!-height!],[x!,topY!]]
              : [[cx,topY!-height!],[x!,topY!-height!],[x!,topY!],[x!+width!,topY!],[x!+width!,topY!-height!]];
            await pdf.append(`${points[0]!.map(formatPdfNumber).join(' ')} m\n`);
            for (const point of points.slice(1))
              await pdf.append(`${point.map(formatPdfNumber).join(' ')} l\n`);
            await pdf.append(`h ${paint}\n`);
          } else await pdf.append(`${[x!,topY!-height!,width!,height!].map(formatPdfNumber).join(' ')} re ${paint}\n`);
          if (paint === 'W n') {
            const [,first,count,angle,scaled,flipH] = gradient!;
            if (gradient![6] || !gradient![7] || gradient!.slice(9,13).some(value => value !== 0) || gradient![17])
              await paintPptxGradientImage(pdf, storage, signal, slide.gradientStops, gradient!, x!, topY!, width!, height!, rotation!, Boolean(flipV), geometryKind!);
            else await paintPptxGradient(pdf, slide.gradientStops, first!, count!, angle!, Boolean(scaled), x!, topY!, width!, height!, Boolean(flipH), Boolean(flipV));
            await pdf.append('Q\n');
          }
        }
        await pdf.append('Q\n');
      }
      let y=topY!-topInset!,left=x!+leftInset!,previousSize=0;
      if(!wrapping&&autoFit){
        // No-wrap auto-fit changes text width about the source shape's center.
        let measured=0;
        for(let paragraph=first!;paragraph<first!+count!;paragraph++){
          const content=await layout(paragraph,fontSize!,Infinity);
          for(let line=0;line<content.lines.count;line++)measured=Math.max(measured,(await content.lines.get(line))[2]!);
        }
        left=cx-(measured+leftInset!+rightInset!)/2+leftInset!;
      }
      if (anchor) {
        // Measure the same wrapped lines before positioning the complete text block.
        // Variable-length layout stays in paged storage, including this measurement pass.
        let depth=0,contentHeight=0,previous=0;
        for(let paragraph=first!;paragraph<first!+count!;paragraph++){
          const {lines,spacing}=await layout(paragraph,fontSize!,wrapping?Math.max(0,width!-leftInset!-rightInset!):Infinity);
          const firstSize=(await lines.get(0))[3]!,lastSize=(await lines.get(lines.count-1))[3]!;
          depth+=spacing>=0?spacing-firstSize/5:Math.max(firstSize,previous);
          for(let line=0;line<lines.count;line++){
            const size=(await lines.get(line))[3]!,next=line+1<lines.count?(await lines.get(line+1))[3]!:size;
            // Include the final line's descender space (one fifth of its em).
            contentHeight=depth+size/5;depth+=spacing>=0?spacing+(size-next)/5:Math.max(size,next)*1.35;
          }
          if(spacing>=0){depth-=spacing-lastSize/5;contentHeight=depth;previous=0;}
          else{depth+=4-lastSize;previous=lastSize;}
        }
        y-=(height!-topInset!-bottomInset!-contentHeight)*anchor;
      }
      for(let paragraph=first!;paragraph<first!+count!;paragraph++){
        const content=await layout(paragraph,fontSize!,wrapping?Math.max(0,width!-leftInset!-rightInset!):Infinity);
        const firstSize=(await content.lines.get(0))[3]!,lastSize=(await content.lines.get(content.lines.count-1))[3]!;
        y-=content.spacing>=0?content.spacing-firstSize/5:Math.max(firstSize,previousSize);
        y=await paint(content,left,y,Math.max(0,width!-leftInset!-rightInset!),[cos,-sin,sin,cos,cx-cos*cx-sin*cy,cy+sin*cx-cos*cy]);
        // Continue from the next paragraph's top, including the complete final fixed box.
        if(content.spacing>=0){y+=content.spacing-lastSize/5;previousSize=0;}
        else{y+=lastSize-4;previousSize=lastSize;}
      }
      await pdf.append('Q\n');
    }
  }else if(!slide.tables.count){
    let y=300;for(let index=1;index<slide.paragraphs.count;index++){y=await paint(await layout(index,14,568),52,y);y-=6;}
  }
  for(let index=0;index<slide.tables.count;index++){
    const [block,x,topY,width,firstCell,firstRow,firstColumn,columnCount,gridWidth,hasBorders]=await slide.tables.get(index),table=(await slide.cells.table(slide.cells.snapshot(),block!))!;let rowTop=topY!,cellParagraph=firstCell!;
    // Retain visible row geometry so cell fills cannot cover half a border.
    const borderRows=hasBorders?new SlideRecords(storage,4):undefined;
    async function cellWidthAt(cell: number, count: number, first = cellParagraph): Promise<number> {
      const span=(await slide.cellLayouts.get(first+cell))[6]!;
      if(!span)return 0;
      const end=Math.min(count,cell+span);
      if(columnCount!==table.columns || !(gridWidth!>0))return (end-cell)*width!/table.columns;
      let emu=0;
      for(let column=cell;column<end;column++)emu+=(await slide.columnWidths.get(firstColumn!+column))[0]!;
      return emu*width!/gridWidth!;
    }
    const measuredRows=new SlideRecords(storage,1),measuredCells=new SlideRecords(storage,1);
    let merged=false;
    for(let row=0;row<table.rows;row++){
      let height=(await slide.rowHeights.get(firstRow!+row))[0]!;
      const count=await table.cells(row);
      // DrawingML rows are minimum heights. Measure the same wrapped lines we paint,
      // including authored top/bottom cell insets and the last descender.
      for(let cell=0;cell<count;cell++){
        const cellWidth=await cellWidthAt(cell,count);
        if(!cellWidth){await measuredCells.add([0]);continue;}
        const [span]=await slide.cellSpans.get(cellParagraph+cell);
        if(span!==1)merged=true;
        if(span===0){await measuredCells.add([0]);continue;}
        const [first,paragraphCount,left,right,top,bottom,,anchor,direction]=await slide.cellLayouts.get(cellParagraph+cell);
        let depth=0,previous=0,contentTop=Infinity,contentBottom=-Infinity;
        for(let paragraph=first!;paragraph<first!+paragraphCount!;paragraph++){
          const {lines,pieces}=await layout(paragraph,10,direction?0:Math.max(0,cellWidth-left!-right!),false,slide.cellParagraphs);
          for(let line=0;line<lines.count;line++){
            const [start,end,lineWidth,size]=await lines.get(line);
            if(direction)depth=Math.max(depth,lineWidth!);
            else {depth+=previous?Math.max(previous,size!)*1.35:size!;previous=size!;}
            if(anchor&&!direction){
              // Font bounds determine the block height, independently of the
              // existing baseline placement. Keep every wrapped line in storage.
              if(start===end){contentTop=Math.min(contentTop,depth-size!);contentBottom=Math.max(contentBottom,depth+size!/5);}
              for(let piece=start!;piece<end!;piece++){
                const [,,fontSize,,family,bold,italic,,,rise]=await pieces.get(piece);
                const ascent=docxFontAscent(fontSize!,!!bold,!!italic,docxFontFamilies[family!]);
                const height=pptxFontLineHeight(fontSize!,!!bold,!!italic,docxFontFamilies[family!]!);
                contentTop=Math.min(contentTop,depth-rise!-ascent);
                contentBottom=Math.max(contentBottom,depth-rise!+height-ascent);
                await yieldTurn(signal);
              }
            }
          }
        }
        await measuredCells.add([anchor&&!direction?contentBottom-contentTop:0]);
        let remaining=0;
        for(let next=row+1;next<Math.min(table.rows,row+span!);next++){
          remaining+=(await slide.rowHeights.get(firstRow!+next))[0]!;
          await yieldTurn(signal);
        }
        height=Math.max(height,(direction?left!+right!:top!+bottom!)+depth+previous/5-remaining);
        await yieldTurn(signal);
      }
      await measuredRows.add([height]);cellParagraph+=count;
    }
    cellParagraph=firstCell!;
    for(let row=0;row<table.rows;row++){
      if(rowTop<=0)break;
      const height=(await measuredRows.get(row))[0]!,count=await table.cells(row);
      const cellHeight=async(cell:number)=>{
        const [span]=await slide.cellSpans.get(cellParagraph+cell);
        let total=0;
        for(let next=row;next<Math.min(table.rows,row+span!);next++){
          total+=(await measuredRows.get(next))[0]!;
          await yieldTurn(signal);
        }
        return total;
      };
      const bottom=rowTop-height;
      // Skip fully off-page rows without moving or discarding partial rows.
      if(!merged&&bottom>=pageHeight){rowTop=bottom;cellParagraph+=count;await yieldTurn(signal);continue;}
      await borderRows?.add([row,rowTop,bottom,cellParagraph]);
      // Paint all cell backgrounds before row borders and text.
      let fillLeft=x!;
      for(let cell=0;cell<count;cell++){
        const cellWidth=await cellWidthAt(cell,count);
        if(!cellWidth)continue;
        const [fill]=await slide.cellFills.get(cellParagraph+cell);
        const fillHeight=await cellHeight(cell);
        if(fill!>=0&&fillHeight>0){
          const color=[16,8,0].map(shift=>formatPdfNumber((fill!>>shift&255)/255)).join(' ');
          await pdf.append(`q\n${color} rg\n${formatPdfNumber(fillLeft)} ${formatPdfNumber(rowTop-fillHeight)} ${formatPdfNumber(cellWidth)} ${formatPdfNumber(fillHeight)} re f\nQ\n`);
        }
        fillLeft+=cellWidth;
      }
      if(!merged&&!hasBorders)await pdf.append(row===0?`q\n0.5 0.55 0.62 RG\n0.75 w\n${formatPdfNumber(x!)} ${formatPdfNumber(bottom)} ${formatPdfNumber(width!)} ${formatPdfNumber(height)} re\nS\nQ\n`:`q\n0.7 0.72 0.75 RG\n0.5 w\n${formatPdfNumber(x!)} ${formatPdfNumber(bottom)} ${formatPdfNumber(width!)} ${formatPdfNumber(height)} re\nS\nQ\n`);
      let left=x!;
      for(let cell=0;cell<count;cell++){
        const cellWidth=await cellWidthAt(cell,count);
        if(!cellWidth)continue;
        if(!merged&&cell&&!hasBorders)await pdf.append(`q\n0.7 0.72 0.75 RG\n0.5 w\n${formatPdfNumber(left)} ${formatPdfNumber(bottom)} m\n${formatPdfNumber(left)} ${formatPdfNumber(rowTop)} l\nS\nQ\n`);
        const frameHeight=await cellHeight(cell);
        if(!frameHeight){left+=cellWidth;continue;}
        if(merged&&!hasBorders)await pdf.append(`q\n0.7 0.72 0.75 RG\n0.5 w\n${formatPdfNumber(left)} ${formatPdfNumber(rowTop-frameHeight)} ${formatPdfNumber(cellWidth)} ${formatPdfNumber(frameHeight)} re\nS\nQ\n`);
        const [first,paragraphCount,marginLeft,marginRight,marginTop,marginBottom,,anchor,direction]=await slide.cellLayouts.get(cellParagraph+cell);
        const usable=Math.max(0,(direction?frameHeight:cellWidth)-marginLeft!-marginRight!);
        let depth=0;
        if(direction===1||direction&&anchor){
          // Clockwise text is left-anchored after rotation. Measure its block
          // height so wrapped lines run right-to-left inside this cell.
          let previous=0,descent=0;
          for(let paragraph=first!;paragraph<first!+paragraphCount!;paragraph++){
            const {lines,pieces}=await layout(paragraph,10,usable,false,slide.cellParagraphs);
            for(let line=0;line<lines.count;line++){
              const [start,end,,size]=await lines.get(line);let ascent=0;descent=0;
              for(let piece=start!;piece<end!;piece++){
                const [,,fontSize,,family,bold,italic]=await pieces.get(piece);
                ascent=Math.max(ascent,docxFontAscent(fontSize!,!!bold,!!italic,docxFontFamilies[family!]));
                descent=Math.max(descent,docxFontDescent(fontSize!,!!bold,!!italic,docxFontFamilies[family!]));
                await yieldTurn(signal);
              }
              depth+=previous?Math.max(previous,size!)*1.35:Math.round(Math.round((ascent||docxFontAscent(size!))*600/72)*2540/600)*72/2540;
              descent||=docxFontDescent(size!);previous=size!;
            }
          }
          depth+=Math.round(Math.round(descent*600/72)*2540/600)*72/2540;
        }
        const contentHeight=direction?depth:(await measuredCells.get(cellParagraph+cell-firstCell!))[0]!;
        const anchorOffset=Math.max(0,(direction?cellWidth:frameHeight)-marginTop!-marginBottom!-contentHeight)*anchor!;
        const transform=direction===1?[0,-1,1,0,left+marginTop!+anchorOffset+depth,rowTop-marginLeft!]
          :direction===-1?[0,1,-1,0,left+marginTop!+anchorOffset,rowTop-frameHeight+marginRight!]:undefined;
        if(transform)await pdf.append(`q\n${transform.map(formatPdfNumber).join(' ')} cm\n`);
        let y=transform?0:rowTop-marginTop!-anchorOffset,previous=0;
        for(let paragraph=first!;paragraph<first!+paragraphCount!;paragraph++){
          const content=await layout(paragraph,10,usable,false,slide.cellParagraphs);
          const [start,end,,size]=await content.lines.get(0);
          if(previous)y-=Math.max(previous,size!)*1.35;
          else {
            let ascent=0;
            for(let piece=start!;piece<end!;piece++){
              const [,,fontSize,,family,bold,italic]=await content.pieces.get(piece);
              ascent=Math.max(ascent,docxFontAscent(fontSize!,!!bold,!!italic,docxFontFamilies[family!]));
              await yieldTurn(signal);
            }
            // Impress measures fonts on its 600dpi reference device, then
            // converts the ascent to DrawingML layout's hundredths of a mm.
            y-=Math.round(Math.round((ascent||docxFontAscent(size!))*600/72)*2540/600)*72/2540;
          }
          y=await paint(content,transform?0:left+marginLeft!,y,usable,transform,"0.15 0.15 0.15");
          previous=(await content.lines.get(content.lines.count-1))[3]!;
          y+=previous*1.35;
        }
        if(transform)await pdf.append('Q\n');
        left+=cellWidth;
      }
      cellParagraph+=count;rowTop=bottom;await yieldTurn(signal);
    }
    if(borderRows){
      const borderEdges=new SlideRecords(storage,12);
      const horizontalJunctions=new IntegerTable(storage),verticalJunctions=new IntegerTable(storage);
      const horizontalStarts=new IntegerTable(storage),verticalStarts=new IntegerTable(storage),paintedEdges=new IntegerTable(storage);
      const junction=(row:number,column:number)=>(BigInt(row)<<32n)|BigInt(column);
      for(let record=0;record<borderRows.count;record++){
        const [row,top,bottom,first]=await borderRows.get(record),count=await table.cells(row!);
        const aboveCount=row!>0?await table.cells(row!-1):0,belowCount=row!+1<table.rows?await table.cells(row!+1):0;
        let left=x!,previousCell: number | undefined;
        for(let cell=0;cell<count;cell++){
          const cellWidth=await cellWidthAt(cell,count,first!);
          if(!cellWidth)continue;
          const span=(await slide.cellLayouts.get(first!+cell))[6]!;
          const [verticalSpan]=await slide.cellSpans.get(first!+cell);
          if(!verticalSpan){previousCell=cell;left+=cellWidth;continue;}
          let cellBottom=bottom!;
          for(let next=row!+1;next<Math.min(table.rows,row!+verticalSpan);next++){
            cellBottom-=(await measuredRows.get(next))[0]!;
            await yieldTurn(signal);
          }
          const borders=await slide.cellBorders.get(first!+cell);
          const edge=async(side:number,neighbor:number|undefined,opposite:number,x1:number,y1:number,x2:number,y2:number)=>{
            let color=borders[side*3]!,weight=borders[side*3+1]!,pattern=borders[side*3+2]!;
            if(neighbor!==undefined){
              const adjacent=await slide.cellBorders.get(neighbor),paint=adjacent[opposite*3]!,size=adjacent[opposite*3+1]!,dash=adjacent[opposite*3+2]!;
              const authored=!Number.isNaN(color)||!Number.isNaN(weight)||!Number.isNaN(pattern),other=!Number.isNaN(paint)||!Number.isNaN(size)||!Number.isNaN(dash);
              // An authored edge supersedes the fallback. Visible neighboring edges
              // survive noFill; competing visible edges use the greater width.
              if(other&&(!authored||(color<0&&paint>=0)||(paint>=0&&color>=0&&size>weight))){color=paint;weight=size;pattern=dash;}
            }
            if(color<0||weight===0)return;
            const header=row===0&&(side!==0||cell===0);
            if(Number.isNaN(weight))weight=header?0.75:0.5;
            const startRow=side===2?row!:row!+verticalSpan!,endRow=side===3?row!+verticalSpan!:row!;
            const startColumn=side===1?cell+span:cell,endColumn=side===0?cell:cell+span;
            await borderEdges.add([x1,y1,x2,y2,color,weight,Number(header),startRow,startColumn,endRow,endColumn,pattern]);
            if(pattern>0)await (side<2?verticalStarts:horizontalStarts).set(
              side<2?junction(endRow,endColumn):junction(startRow,startColumn),BigInt(borderEdges.count));
            const junctions=side<2?verticalJunctions:horizontalJunctions;
            for(let offset=0;offset<=(side<2?verticalSpan!:span);offset++){
              const key=side<2?junction(row!+offset,startColumn):junction(startRow,cell+offset);
              const previous=Number(await junctions.get(key));
              if(!previous||(await borderEdges.get(previous-1))[5]!<weight)await junctions.set(key,BigInt(borderEdges.count));
              await yieldTurn(signal);
            }
          };
          await edge(0,previousCell===undefined?undefined:first!+previousCell,1,left,cellBottom,left,top!);
          if(cell+span>=count)await edge(1,undefined,0,left+cellWidth,cellBottom,left+cellWidth,top!);
          await edge(2,cell<aboveCount?first!-aboveCount+cell:undefined,3,left,top!,left+cellWidth,top!);
          if(verticalSpan>1||cell>=belowCount||record===borderRows.count-1)await edge(3,verticalSpan===1&&cell<belowCount?first!+count+cell:undefined,2,left,cellBottom,left+cellWidth,cellBottom);
          previousCell=cell;left+=cellWidth;await yieldTurn(signal);
        }
      }
      // Resolve joins after collecting visible edges, so noFill, shared-edge
      // precedence and merged cells all use the geometry that will be painted.
      for(let edge=0;edge<borderEdges.count;edge++){
        if(await paintedEdges.get(BigInt(edge)))continue;
        const values=await borderEdges.get(edge);
        let [x1,y1,x2,y2]=values;
        const [, , , ,color,weight,header,,,,,pattern]=values;
        let [startRow,startColumn,endRow,endColumn]=values.slice(7,11);
        const horizontal=y1===y2,junctions=horizontal?verticalJunctions:horizontalJunctions;
        // Paint matching collinear patterned edges as one stroke. Index raw cell
        // junctions so missing/noFill edges and style changes break the run.
        while(pattern!>0){
          const next=Number((await (horizontal?horizontalStarts:verticalStarts).get(
            horizontal?junction(endRow!,endColumn!):junction(startRow!,startColumn!)))??0n)-1;
          if(next<0||next===edge||await paintedEdges.get(BigInt(next)))break;
          const adjacent=await borderEdges.get(next);
          if(!Object.is(color,adjacent[4])||weight!==adjacent[5]||pattern!==adjacent[11]
            ||(Number.isNaN(color)&&header!==adjacent[6]))break;
          if(horizontal){
            if(x2!==adjacent[0]||y1!==adjacent[1]||y2!==adjacent[3])break;
            x2=adjacent[2];endRow=adjacent[9];endColumn=adjacent[10];
          }else{
            if(y1!==adjacent[3]||x1!==adjacent[0]||x2!==adjacent[2])break;
            y1=adjacent[1];startRow=adjacent[7];startColumn=adjacent[8];
          }
          await paintedEdges.set(BigInt(next),1n);
          await yieldTurn(signal);
        }
        const start=Number(await junctions.get(junction(startRow!,startColumn!))),end=Number(await junctions.get(junction(endRow!,endColumn!)));
        const before=start?(await borderEdges.get(start-1))[5]!/2:0,after=end?(await borderEdges.get(end-1))[5]!/2:0;
        if(horizontal){x1!-=before;x2!+=after;}else{y1!-=before;y2!+=after;}
        const fallback=header?"0.5 0.55 0.62":"0.7 0.72 0.75";
        const rgb=Number.isNaN(color)?fallback:[16,8,0].map(shift=>formatPdfNumber((color!>>shift&255)/255)).join(' ');
        // Impress table dashes use fixed point lengths, independent of line width.
        const dash=pattern===1?"8 2.5":pattern===2?"0.5 1":pattern===3?"8 2.5 2.5 2.5":pattern===4?"8 2.5 2.5 2.5 2.5 2.5":"";
        // Impress starts vertical dash runs at their top endpoint.
        if(pattern!>0&&!horizontal)[y1,y2]=[y2,y1];
        await pdf.append(`q\n[${dash}] 0 d\n${rgb} RG\n${formatPdfNumber(weight!)} w\n${formatPdfNumber(x1!)} ${formatPdfNumber(y1!)} m\n${formatPdfNumber(x2!)} ${formatPdfNumber(y2!)} l\nS\nQ\n`);
        await yieldTurn(signal);
      }
    }
  }
}
