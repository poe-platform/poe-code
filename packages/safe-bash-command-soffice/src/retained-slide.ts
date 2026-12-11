import { decodeJpegToStorage } from "@poe-code/image-ast";
import { IntegerTable, type PagedStorage } from "@poe-code/safe-fs/storage";
import { formatPdfNumber, cosString, encodeWinAnsiBytes, serializeCosNodeBytes, measureStandard14TextWidth } from "@poe-code/pdf-ast";
import { yieldTurn } from "safe-bash-contracts/yield";
import { RetainedOfficeBlocks } from "./retained-office-blocks.js";
import { RetainedPdf } from "./retained-pdf-storage.js";
import { retainPdfImage } from "./retained-pdf-image.js";
import type { SofficeSnapshot } from "./retained-input.js";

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
  readonly boxes: SlideRecords;
  readonly images: SlideRecords;
  readonly tables: SlideRecords;
  readonly cells: RetainedOfficeBlocks;
  constructor(storage: PagedStorage, signal: AbortSignal) {
    this.colors = new SlideRecords(storage, 3);
    this.background = new SlideRecords(storage, 6);
    this.paragraphs = new SlideRecords(storage, 2); this.boxes = new SlideRecords(storage, 13);
    this.images = new SlideRecords(storage, 6); this.tables = new SlideRecords(storage, 4);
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
  const text = async (chunks: AsyncIterable<Uint8Array | {bytes: Uint8Array; color?: string}>, x: number, y: number, size: number, heading: boolean, color: string, prefix = "") => {
    await pdf.append(`q\n${color} rg\nBT\n/${heading ? "Heading" : "Body"} ${formatPdfNumber(size)} Tf\n1 0 0 1 ${formatPdfNumber(x!)} ${formatPdfNumber(y)} Tm\n`);
    if (prefix) { await pdf.append(serializeCosNodeBytes(cosString(encodeWinAnsiBytes(prefix)))); await pdf.append(" Tj\n"); }
    const decoder = new TextDecoder("utf-8", {ignoreBOM: true});
    for await (const chunk of chunks) {
      const bytes=chunk instanceof Uint8Array?chunk:chunk.bytes;
      await pdf.append(`${chunk instanceof Uint8Array?color:chunk.color??color} rg\n`);
      const value = decoder.decode(bytes, {stream: true});
      if (value) { await pdf.append(serializeCosNodeBytes(cosString(encodeWinAnsiBytes(value)))); await pdf.append(" Tj\n"); }
    }
    const tail = decoder.decode(); if (tail) { await pdf.append(serializeCosNodeBytes(cosString(encodeWinAnsiBytes(tail)))); await pdf.append(" Tj\n"); }
    await pdf.append("ET\nQ\n");
  };
  const wrap = async (span: SofficeSnapshot, maximum: number, x: number, startY: number, size: number, lineHeight: number, clip: boolean, bullet = true) => {
    const words = new SlideRecords(storage, 3), decoder = new TextDecoder("utf-8", {ignoreBOM:true});
    let position = 0, start = 0, bytes = 0, units = 0;
    const finish = async () => {if (bytes) await words.add([start,bytes,units]); bytes = 0; units = 0;};
    const scan = async (value: string) => { for (const char of value) {const length=encoder.encode(char).length;if (!char.trim()) await finish();else {if (!bytes)start=position;bytes+=length;units+=char.length;}position+=length;} };
    for await (const chunk of read(span.position,span.size)) {await scan(decoder.decode(chunk,{stream:true}));await yieldTurn(signal);}await scan(decoder.decode());await finish();
    let first=0,y=startY,line=0;
    do {
      let end=first,length=0;
      while(end<words.count){const next=(await words.get(end))[2]!;if(end>first&&length+1+next>maximum)break;length+=(end>first?1:0)+next;end++;}
      async function* chunks(){for(let word=first;word<end;word++){if(word>first)yield Uint8Array.of(32);const [offset,size]=await words.get(word);yield* painted(span.position+offset!,size!);}}
      if(!clip||y>=14){await text(chunks(),x,y,size,false,"0.18 0.2 0.24",bullet ? line===0?"- ":"  " : "");y-=lineHeight;}
      first=end;line++;await yieldTurn(signal);
    }while(first<words.count);
    return y;
  };
  for (let index=0;index<slide.background.count;index++) {
    const [position,size,x,y,width,fontSize]=await slide.background.get(index);
    await wrap({position:position!,size:size!},Math.max(1,Math.floor(width!/(fontSize!*0.52))),x!,y!,fontSize!,fontSize!*1.35,false,false);
  }
  if (slide.paragraphs.count && (!slide.boxes.count || (await slide.boxes.get(0))[0] !== 0)) {
    const [titlePosition,titleSize]=await slide.paragraphs.get(0);
    await text(painted(titlePosition!,titleSize!),40,pageHeight-40,22,true,"0 0 0");
  }
  for(let index=0;index<slide.images.count;index++){
    const [position,size,x,y,width,height]=await slide.images.get(index), image=await retainPdfImage(storage,{position:position!,size:size!,width:width!,height:height!},signal);
    if(!image)throw new Error("Invalid PPTX image");
    if(image.jpeg)await decodeJpegToStorage({size:size!,read:(offset,length)=>storage.read(position!+offset,length)},storage,signal);
    await pdf.image(image,{x:x!,y:y!,width:width!,height:height!});
  }
  let cursorY=330;
  if(slide.boxes.count){
    for(let index=0;index<slide.boxes.count;index++){
      const [first,count,x,topY,width,height,fontSize,rotation,leftInset,topInset,rightInset,wrapping,autoFit]=await slide.boxes.get(index);
      // DrawingML rotates clockwise about this shape's center, in slide space.
      const radians=rotation!*Math.PI/180,cos=Math.cos(radians),sin=Math.sin(radians),cx=x!+width!/2,cy=topY!-height!/2;
      await pdf.append(`q\n${[cos,-sin,sin,cos,cx-cos*cx-sin*cy,cy+sin*cx-cos*cy].map(formatPdfNumber).join(' ')} cm\n`);
      let y=topY!-topInset!-fontSize!,left=x!+leftInset!;
      if(!wrapping&&autoFit){
        // No-wrap auto-fit changes text width about the source shape's center.
        let measured=0;
        for(let paragraph=first!;paragraph<first!+count!;paragraph++){
          const [position,size]=await slide.paragraphs.get(paragraph),decoder=new TextDecoder('utf-8',{ignoreBOM:true});let advance=0;
          for await(const bytes of read(position!,size!)){advance+=measureStandard14TextWidth(decoder.decode(bytes,{stream:true}),'Helvetica',fontSize!);await yieldTurn(signal);}
          advance+=measureStandard14TextWidth(decoder.decode(),'Helvetica',fontSize!);measured=Math.max(measured,advance);
        }
        left=cx-(measured+leftInset!+rightInset!)/2+leftInset!;
      }
      for(let paragraph=first!;paragraph<first!+count!;paragraph++){
        const [position,size]=await slide.paragraphs.get(paragraph);
        if(wrapping)y=await wrap({position:position!,size:size!},Math.max(1,Math.floor((width!-leftInset!-rightInset!)/(fontSize!*0.52))),left,y,fontSize!,fontSize!*1.35,false,false);
        else {await text(painted(position!,size!),left,y,fontSize!,false,'0.18 0.2 0.24');y-=fontSize!*1.35;}
        y-=4;
      }
      await pdf.append('Q\n');
    }
  }else if(!slide.tables.count){
    let y=300;for(let index=1;index<slide.paragraphs.count;index++){const [position,size]=await slide.paragraphs.get(index);y=await wrap({position:position!,size:size!},78,52,y,14,20,false);y-=6;}
  }
  for(let index=0;index<slide.tables.count;index++){
    const [block,x,topY,width]=await slide.tables.get(index),table=(await slide.cells.table(slide.cells.snapshot(),block!))!,cellWidth=width!/table.columns;let rowTop=Math.min(topY!,cursorY);
    for(let row=0;row<table.rows;row++){
      const bottom=rowTop-22;if(bottom<14)break;
      await pdf.append(row===0?`q\n0.92 0.94 0.97 rg\n0.5 0.55 0.62 RG\n0.75 w\n${formatPdfNumber(x!)} ${formatPdfNumber(bottom)} ${formatPdfNumber(width!)} 22 re\nB\nQ\n`:`q\n0.7 0.72 0.75 RG\n0.5 w\n${formatPdfNumber(x!)} ${formatPdfNumber(bottom)} ${formatPdfNumber(width!)} 22 re\nS\nQ\n`);
      for(let cell=0,count=await table.cells(row);cell<count;cell++){
        const left=x!+cell*cellWidth;
        if(cell)await pdf.append(`q\n0.7 0.72 0.75 RG\n0.5 w\n${formatPdfNumber(left)} ${formatPdfNumber(bottom)} m\n${formatPdfNumber(left)} ${formatPdfNumber(rowTop)} l\nS\nQ\n`);
        await text(table.streamCell(row,cell),left+6,bottom+6,10,row===0,"0.15 0.15 0.15");
      }
      rowTop-=22;await yieldTurn(signal);
    }
    cursorY=rowTop-8;
  }
  await pdf.finishPage();
}
