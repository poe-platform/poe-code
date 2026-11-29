import type {PdfPixelStorage,PdfRect} from '../ast.js';
import type {PdfIndexStorage} from '../cos/object-index.js';
import {appendStoredRecord,readStoredRecord,writeStoredRecord} from '../content/stored-record.js';
import {mergeBBox} from './text-glyphs.js';
import {PdfTextRecordOrder,type PdfTextRecordOrderOptions} from './text-record-order.js';
import type {PdfOrderedTextGlyph} from './ordered-text-glyphs.js';
interface Line {first:number;bbox:PdfRect;baseline:number;region:number}
/** Delay column choice until every line is classified, retaining only counters
 * and the previous line's geometry per column. Glyph chains and the stable line order use backing. */
export async function* logicalTextGlyphs(input:AsyncIterable<PdfOrderedTextGlyph>,backing:PdfPixelStorage,storage:PdfIndexStorage,pageWidth:number,options:PdfTextRecordOrderOptions={}):AsyncGenerator<PdfOrderedTextGlyph,void,void>{
  let left=0,right=0,connected=false;
  let region=backing.allocate(1);
  async function finishRegion(){await backing.write(region,Uint8Array.of(connected&&left>0&&right>0?1:0),options.signal?{signal:options.signal}:undefined);region=backing.allocate(1);left=right=0;connected=false;previous.length=0;}
  const previous:({baseline:number;fontSize:number}|undefined)[]=[];
  const midpoint=pageWidth/2;
  const column=(box:PdfRect)=>box[2]<=midpoint+18?0:box[0]>=midpoint-18?1:2;
  async function* lines(){
    let first=-1,last=-1,box:PdfRect|undefined,baseline=0,fontSize=0;
    async function finish(){if(!box)return undefined;const side=column(box);if(side===2)await finishRegion();if(side===0)left++;else if(side===1)right++;
      // Poppler joins column lines only within 1.5 font sizes. Isolated
      // blocks retain geometric row order, even on opposite page halves.
      if(side<2){const prior=previous[side];if(prior&&prior.baseline-baseline>0&&prior.baseline-baseline<=prior.fontSize*1.5)connected=true;previous[side]={baseline,fontSize};}
      const position=await writeStoredRecord(backing,{first,bbox:box,baseline,region},-1,options.signal);
      if(side===2)await finishRegion();
      return position;}
    for await(const glyph of input){
      options.signal?.throwIfAborted();
      if(glyph.lineStart){const position=await finish();if(position!==undefined)yield position;first=last=-1;box=undefined;baseline=glyph.baselineY;fontSize=glyph.fontSize;}
      last=await appendStoredRecord(backing,glyph,last,options.signal);if(first===-1)first=last;
      if(glyph.unicode!==' '&&glyph.unicode!=='\t')box=box?mergeBBox(box,glyph.bbox):[...glyph.bbox];
    }
    const position=await finish();if(position!==undefined)yield position;
    await finishRegion();
  }
  const order=await PdfTextRecordOrder.create(lines(),async(a,b)=>{
    const x=(await readStoredRecord<Line>(backing,a,options.signal)).value,y=(await readStoredRecord<Line>(backing,b,options.signal)).value;
    if(x.region!==y.region)return x.region-y.region;
    if(!(await backing.read(x.region,1,options.signal?{signal:options.signal}:undefined))[0])return a-b;
    return column(x.bbox)-column(y.bbox)||y.baseline-x.baseline;
  },storage,options);
  let failed=false;
  try{for await(const position of order.values()){
    const line=(await readStoredRecord<Line>(backing,position,options.signal)).value;
    let at=line.first,work=0;
    while(at!==-1){if(++work%64===0)await new Promise<void>(resolve=>setTimeout(resolve,0));options.signal?.throwIfAborted();const record=await readStoredRecord<PdfOrderedTextGlyph>(backing,at,options.signal);yield record.value;at=record.next;}
  }}catch(error){failed=true;throw error;}finally{await order.close().catch(error=>{if(!failed)throw error;});}
}
