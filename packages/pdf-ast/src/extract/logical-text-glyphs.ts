import type {PdfPixelStorage,PdfRect} from '../ast.js';
import type {PdfIndexStorage} from '../cos/object-index.js';
import {appendStoredRecord,readStoredRecord} from '../content/stored-record.js';
import {mergeBBox} from './text-glyphs.js';
import {PdfTextRecordOrder,type PdfTextRecordOrderOptions} from './text-record-order.js';
import {logicalTextOrder,type LogicalColumn,type LogicalOrderReply} from './logical-text-order.js';
import type {PdfOrderedTextGlyph} from './ordered-text-glyphs.js';
interface Line {first:number;bbox:PdfRect;baseline:number;fontSize:number}
/** Glyph chains, learned columns and region assignments all use caller backing. */
export async function* logicalTextGlyphs(input:AsyncIterable<PdfOrderedTextGlyph>,backing:PdfPixelStorage,storage:PdfIndexStorage,options:PdfTextRecordOrderOptions={}):AsyncGenerator<PdfOrderedTextGlyph,void,void>{
  let firstLine=-1,lastLine=-1,count=0;
  let first=-1,last=-1,box:PdfRect|undefined,baseline=0,fontSize=0;
  async function finish(){if(!box)return;lastLine=await appendStoredRecord(backing,{first,bbox:box,baseline,fontSize},lastLine,options.signal);if(firstLine===-1)firstLine=lastLine;count++;}
  for await(const glyph of input){
    options.signal?.throwIfAborted();
    if(glyph.lineStart){await finish();first=last=-1;box=undefined;baseline=glyph.baselineY;fontSize=glyph.fontSize;}
    last=await appendStoredRecord(backing,glyph,last,options.signal);if(first===-1)first=last;
    if(glyph.unicode!==' '&&glyph.unicode!=='\t')box=box?mergeBBox(box,glyph.bbox):[...glyph.bbox];
  }
  await finish();
  const buffer=new Uint8Array(64),view=new DataView(buffer.buffer),io=options.signal?{signal:options.signal}:undefined;
  async function write(position:number,values:readonly number[]){values.forEach((value,i)=>view.setFloat64(i*8,value));await backing.write(position,buffer.subarray(0,values.length*8),io);}
  async function read(position:number,length:number){const bytes=await backing.read(position,length*8,io),data=new DataView(bytes.buffer,bytes.byteOffset,bytes.byteLength);return Array.from({length},(_,i)=>data.getFloat64(i*8));}
  const lines=backing.allocate(count*24),regions=backing.allocate((count*2+1)*8),columns=backing.allocate(0);
  let position=firstLine;
  for(let i=0;i<count;i++){await write(lines+i*24,[position,0,0]);position=(await readStoredRecord<Line>(backing,position,options.signal)).next;}
  const program=logicalTextOrder(count);let reply:LogicalOrderReply,work=0,columnCount=0;
  for(let step=program.next();!step.done;step=program.next(reply)){
    options.signal?.throwIfAborted();if(++work%256===0)await new Promise<void>(resolve=>setTimeout(resolve,0));
    const request=step.value;reply=undefined;
    if(request.kind==='line'){const [position]=await read(lines+request.index*24,1);reply=(await readStoredRecord<Line>(backing,position!,options.signal)).value;}
    else if(request.kind==='read')reply=await read(columns+request.index*64,8) as LogicalColumn;
    else if(request.kind==='write'){if(request.index===columnCount){backing.allocate(64);columnCount++;}await write(columns+request.index*64,request.column);}
    else if(request.kind==='assign')await write(lines+request.index*24+8,[request.region,request.column]);
    else await write(regions+request.index*8,[request.connected?1:0]);
  }
  async function* identities(){for(let i=0;i<count;i++)yield lines+i*24;}
  const order=await PdfTextRecordOrder.create(identities(),async(a,b)=>{
    const x=await read(a,3),y=await read(b,3);
    if(x[1]!==y[1])return x[1]!-y[1]!;
    if(!(await read(regions+x[1]!*8,1))[0])return a-b;
    if(x[2]!==y[2])return x[2]!-y[2]!;
    const left=(await readStoredRecord<Line>(backing,x[0]!,options.signal)).value,right=(await readStoredRecord<Line>(backing,y[0]!,options.signal)).value;
    return right.baseline-left.baseline;
  },storage,options);
  let failed=false;
  try{for await(const identity of order.values()){
    const [position]=await read(identity,1),line=(await readStoredRecord<Line>(backing,position!,options.signal)).value;
    let at=line.first,work=0;
    while(at!==-1){if(++work%64===0)await new Promise<void>(resolve=>setTimeout(resolve,0));options.signal?.throwIfAborted();const record=await readStoredRecord<PdfOrderedTextGlyph>(backing,at,options.signal);yield record.value;at=record.next;}
  }}catch(error){failed=true;throw error;}finally{await order.close().catch(error=>{if(!failed)throw error;});}
}
