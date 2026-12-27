import type {PdfPixelStorage,PdfRect} from '../ast.js';
import type {PdfIndexStorage} from '../cos/object-index.js';
import {appendStoredRecord,readStoredRecord} from '../content/stored-record.js';
import {readTextGlyphRecord,textGlyphLogicalOffset} from './text-glyph-record.js';
import {mergeBBox} from './text-glyphs.js';
import {PdfTextRecordOrder,type PdfTextRecordOrderOptions} from './text-record-order.js';
import {glyphText} from './stored-text-glyphs.js';
import {numericTextPart,logicalLineGeometry,logicalTextOrder,type LogicalOrderReply,type LogicalLine} from './logical-text-order.js';
import {textDirectionBalance} from './bidi-text.js';
import type {PdfOrderedTextGlyph} from './ordered-text-glyphs.js';
interface Line extends LogicalLine {first:number}
/** Glyph chains, learned columns and region assignments all use caller backing. */
export async function* logicalTextGlyphs(input:AsyncIterable<PdfOrderedTextGlyph>,backing:PdfPixelStorage,storage:PdfIndexStorage,options:PdfTextRecordOrderOptions&{readonly colSpacing?:number|undefined}={}):AsyncGenerator<PdfOrderedTextGlyph,void,void>{
  const signal=options.signal??new AbortController().signal;
  const buffer=new Uint8Array(24),view=new DataView(buffer.buffer),io={signal};
  let firstLine=-1,lastLine=-1,count=0,directionBalance=0;
  let first=-1,last=-1,box:PdfRect|undefined,reference:PdfOrderedTextGlyph|undefined,fontSize=0,numeric=true,sourceRun=-1;
  async function finish(){if(!box)return;lastLine=await appendStoredRecord(backing,{first,...logicalLineGeometry(box,reference!),fontSize,numeric,sourceRun},lastLine,options.signal);if(firstLine===-1)firstLine=lastLine;count++;}
  for await(const glyph of input){
    options.signal?.throwIfAborted();
    if(glyph.lineStart){await finish();first=last=-1;box=undefined;numeric=true;reference=glyph;fontSize=glyph.fontSize;sourceRun=glyph.run;}
    if(glyph.run!==sourceRun)sourceRun=-1;
    for await(const part of glyphText(glyph,signal)){directionBalance+=textDirectionBalance(part);if(numeric&&!numericTextPart(part))numeric=false;}
    // The reserved tail keeps logical links on the glyph's page. The original
    // record, including its run/duplicate links and text prefix, stays intact.
    const position=glyph.recordPosition;
    view.setFloat64(0,-1);
    view.setUint8(8,Number(glyph.lineStart)|(glyph.wordStart===undefined?0:glyph.wordStart?6:2));
    await backing.write(position+textGlyphLogicalOffset,buffer.subarray(0,9),io);
    if(last!==-1){view.setFloat64(0,position);await backing.write(last+textGlyphLogicalOffset,buffer.subarray(0,8),io);}
    last=position;if(first===-1)first=last;
    if(glyph.unicode!==' '&&glyph.unicode!=='\t')box=box?mergeBBox(box,glyph.bbox):[...glyph.bbox];
  }
  await finish();
  async function write(position:number,values:readonly number[]){values.forEach((value,i)=>view.setFloat64(i*8,value));await backing.write(position,buffer.subarray(0,values.length*8),io);}
  async function read(position:number,length:number){const bytes=await backing.read(position,length*8,io),data=new DataView(bytes.buffer,bytes.byteOffset,bytes.byteLength);return Array.from({length},(_,i)=>data.getFloat64(i*8));}
  const lines=backing.allocate(count*24);
  let position=firstLine;
  for(let i=0;i<count;i++){await write(lines+i*24,[position,0,0]);position=(await readStoredRecord<Line>(backing,position,options.signal)).next;}
  const program=logicalTextOrder(count,options.colSpacing,directionBalance>=0);let reply:LogicalOrderReply,work=0;
  for(let step=program.next();!step.done;step=program.next(reply)){
    options.signal?.throwIfAborted();if(++work%256===0)await new Promise<void>(resolve=>setTimeout(resolve,0));
    const request=step.value;reply=undefined;
    if(request.kind==='line'){const [position]=await read(lines+request.index*24,1);reply=(await readStoredRecord<Line>(backing,position!,options.signal)).value;}
    else await write(lines+request.index*24+8,[request.region,Number(request.join)]);
  }
  async function* identities(){for(let i=0;i<count;i++)yield lines+i*24;}
  const order=await PdfTextRecordOrder.create(identities(),async(a,b)=>{
    const x=await read(a,2),y=await read(b,2);
    return x[1]!-y[1]! || a-b;
  },storage,options);
  let failed=false;
  try{for await(const identity of order.values()){
    const [position,,join]=await read(identity,3),line=(await readStoredRecord<Line>(backing,position!,options.signal)).value;
    let at=line.first,work=0;
    while(at!==-1){
      if(++work%64===0)await new Promise<void>(resolve=>setTimeout(resolve,0));
      signal.throwIfAborted();
      const bytes=await backing.read(at+textGlyphLogicalOffset,9,io),link=new DataView(bytes.buffer,bytes.byteOffset,bytes.byteLength);
      const next=link.getFloat64(0),flags=link.getUint8(8);
      const record=await readTextGlyphRecord(backing,at,signal);
      yield {...record.value,recordPosition:at,lineStart:!!(flags&1)&&!(join&&at===line.first),
        ...(flags&2?{wordStart:!!(flags&4)}:{})};
      at=next;
    }
  }}catch(error){failed=true;throw error;}finally{await order.close().catch(error=>{if(!failed)throw error;});}
}
