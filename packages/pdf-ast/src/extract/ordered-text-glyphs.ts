import { TYPE3_WORD_BYTES, type3WordOrder, type Type3Word, type Type3OrderReply } from "./type3-word-order.js";
import type {PdfPixelStorage} from '../ast.js';
import type {PdfIndexStorage} from '../cos/object-index.js';
import {appendTextGlyphRecord,readTextGlyphRecord} from './text-glyph-record.js';
import {PdfTextRuns,compareTextRuns,type PdfTextRunGlyph,PdfTextAccentNormalizer,textDirection,sameTextLine,textWordBreak,PdfTextWordSpacing,PdfTextGlyphOrder,mergeBBox,textGlyphVisible,textGlyphKeys,coincidentTextGeometry} from './text-glyphs.js';
import {glyphText,glyphFontName,sameReplacement,sameGlyphText,type PdfTextGlyph} from './stored-text-glyphs.js';
import {PdfTextRecordOrder,type PdfTextRecordOrderOptions} from './text-record-order.js';
import type {ExtractTextOptions} from './text.js';
/** recordPosition borrows the immutable glyph record in the caller backing. */
export type PdfOrderedTextGlyph = PdfTextGlyph & {readonly recordPosition:number;readonly lineStart:boolean;readonly wordStart?:boolean};
/** Normalize before sorting, retain UTF-16 code units without decoding lone
 * surrogates, and order each geometric line separately. No glyph/line array is
 * collected. The caller keeps record storage alive through the last yield. */
export async function* orderedTextGlyphs(input:Iterable<PdfTextGlyph>|AsyncIterable<PdfTextGlyph>,backing:PdfPixelStorage,storage:PdfIndexStorage,
  options:ExtractTextOptions&PdfTextRecordOrderOptions&{readonly retainFontNames?:boolean}={}):AsyncGenerator<PdfOrderedTextGlyph,void,void>{
  const signal=options.signal??new AbortController().signal,buffer=new Uint8Array(4096),view=new DataView(buffer.buffer);
  const order = new PdfTextGlyphOrder(options.preserveMirroredOrder);
  const runs = new PdfTextRuns(options.preserveMirroredOrder);
  let firstRecord=-1,lastRecord=-1,type3=false,horizontal=true;
  async function* records(){
    let pending:PdfTextGlyph|undefined,work=0;
    // The fixed 64 KiB front cache avoids most backing lookups. Spill heads
    // occupy a dense, half-full hash table rather than sparse radix nodes.
    // Growth rehashes one entry at a time in caller-accounted backing.
    let spillStart = 0, spillCapacity = 0, spillCount = 0;
    async function spillSlot(hash: number): Promise<{position: number; head: number}> {
      let slot = (Math.imul(hash, 2654435761) >>> 0) % spillCapacity;
      for (let probes = 0; ; probes++) {
        if (probes && probes % 64 === 0) await new Promise<void>(resolve => setTimeout(resolve, 0));
        signal.throwIfAborted();
        const position = spillStart + slot * 16, bytes = await backing.read(position, 16, {signal});
        const entry = new DataView(bytes.buffer, bytes.byteOffset, 16), key = entry.getFloat64(0);
        if (!key || key === hash + 1) return {position, head: key ? entry.getFloat64(8) : 0};
        slot = (slot + 1) % spillCapacity;
      }
    }
    async function spillHead(hash: number, head: number): Promise<void> {
      if (!spillCapacity || (spillCount + 1) * 2 > spillCapacity) {
        const previousStart = spillStart, previousCapacity = spillCapacity;
        spillCapacity = Math.max(1024, spillCapacity * 2);
        spillStart = backing.allocate(spillCapacity * 16); spillCount = 0;
        for (let slot = 0; slot < previousCapacity; slot++) {
          if (slot % 64 === 0) { await new Promise<void>(resolve => setTimeout(resolve, 0)); signal.throwIfAborted(); }
          const bytes = await backing.read(previousStart + slot * 16, 16, {signal});
          const entry = new DataView(bytes.buffer, bytes.byteOffset, 16), key = entry.getFloat64(0);
          if (key) await spillHead(key - 1, entry.getFloat64(8));
        }
      }
      const entry = await spillSlot(hash);
      if (!entry.head) spillCount++;
      view.setFloat64(0, hash + 1); view.setFloat64(8, head);
      await backing.write(entry.position, buffer.subarray(0, 16), {signal});
    }
    const seenHashes = new Uint32Array(4096), seenHeads = new Float64Array(4096);
    const seenBits = new Uint8Array(16384);
    const accents = new PdfTextAccentNormalizer();
    async function* stage(glyph:PdfTextGlyph){
      let prefix='';for await(const text of glyphText(glyph,signal)){prefix+=text.slice(0,2-prefix.length);if(prefix.length===2)break;}
      if(!prefix.length&&(glyph.actualText!==undefined||glyph.storedActualText))return;
      if(!textGlyphVisible({...glyph,unicode:prefix},options))return;
      const normalized = accents.push(glyph);
      if (normalized !== glyph) { glyph = normalized; prefix = glyph.unicode.slice(0, 2); }
      if(textDirection(glyph, options.preserveMirroredOrder).diagonal&&(prefix===' '||prefix==='\t'))return;
      let textHash = 0;
      for await (const text of glyphText(glyph, signal)) for (let i = 0; i < text.length; i++) textHash = Math.imul(textHash ^ text.charCodeAt(i), 16777619) >>> 0;
      let ownHash: number | undefined, duplicateNext = 0;
      for (const geometry of textGlyphKeys(glyph)) {
        let hash = textHash;
        for (let i = 0; i < geometry.length; i++) hash = Math.imul(hash ^ geometry.charCodeAt(i), 16777619) >>> 0;
        let head = 0;
        const bucket = (hash & 1023) * 4;
        for (let slot = bucket; slot < bucket + 4; slot++) {
          if (seenHashes[slot] === hash && seenHeads[slot]) { head = seenHeads[slot]!; break; }
        }
        const low = hash & 131071, high = hash >>> 15;
        if (!head && (seenBits[low >>> 3]! & (1 << (low & 7))) && (seenBits[high >>> 3]! & (1 << (high & 7)))) {
          if (spillCapacity) head = (await spillSlot(hash)).head;
        }
        if (ownHash === undefined) { ownHash = hash; duplicateNext = head; }
        for (let position = head; position;) {
          signal.throwIfAborted();
          const previous = (await readTextGlyphRecord(backing, position, signal)).value;
          if (coincidentTextGeometry(previous, glyph) && await sameGlyphText(previous, glyph, signal)) return;
          position = previous.duplicateNext;
        }
      }
      async function store(parts:AsyncIterable<string>){const position=backing.allocate(0);let byteLength=0;for await(const text of parts)for(let at=0;at<text.length;at+=2048){signal.throwIfAborted();const size=Math.min(2048,text.length-at),atByte=backing.allocate(size*2);for(let i=0;i<size;i++)view.setUint16(i*2,text.charCodeAt(at+i));await backing.write(atByte,buffer.subarray(0,size*2),{signal});byteLength+=size*2;}return {position,byteLength,storage:backing};}
      const storedUnicode=await store(glyphText(glyph,signal)),storedFontName=options.retainFontNames?await store(glyphFontName(glyph,signal)):undefined;
      const value:PdfTextGlyph & PdfTextRunGlyph & {duplicateNext:number}={...runs.push({...glyph,unicode:prefix}),duplicateNext,unicode:prefix,charCode:glyph.charCode,bbox:[...glyph.bbox],baselineY:glyph.baselineY,advanceWidth:glyph.advanceWidth,matrix:[...glyph.matrix],...(glyph.vertical?{vertical:true}:{}),fontSize:glyph.fontSize,...(glyph.type3HtmlFontSize!==undefined?{type3HtmlFontSize:glyph.type3HtmlFontSize}:{}),...(glyph.type3FontSize!==undefined?{type3FontSize:glyph.type3FontSize,type3AdvanceWidth:glyph.type3AdvanceWidth}:{}),fontName:'',color:{...glyph.color},storedUnicode,...(storedFontName?{storedFontName}:{})};
      order.observe(value);
      type3 ||= value.type3FontSize!==undefined;
      horizontal &&= !value.vertical&&value.matrix[0]>0&&value.matrix[1]===0;
      lastRecord=await appendTextGlyphRecord(backing,value,lastRecord,signal);if(firstRecord===-1)firstRecord=lastRecord;
      const hash = ownHash!, bucket = (hash & 1023) * 4;
      let slot = bucket + ((hash >>> 10) & 3);
      for (let candidate = bucket; candidate < bucket + 4; candidate++) {
        if (!seenHeads[candidate] || seenHashes[candidate] === hash) { slot = candidate; break; }
      }
      if (seenHeads[slot] && seenHashes[slot] !== hash) {
        await spillHead(seenHashes[slot]!, seenHeads[slot]!);
      }
      seenHashes[slot] = hash; seenHeads[slot] = lastRecord;
      for (const bit of [hash & 131071, hash >>> 15]) seenBits[bit >>> 3]! |= 1 << (bit & 7);
      yield lastRecord;
    }
    for await(const original of input){signal.throwIfAborted();if(++work%64===0)await new Promise<void>(resolve=>setTimeout(resolve,0));
      const glyph:PdfTextGlyph={...(original.textShow!==undefined?{textShow:original.textShow}:{}),unicode:original.unicode,renderMode:original.renderMode,charCode:original.charCode,bbox:[...original.bbox],baselineY:original.baselineY,advanceWidth:original.advanceWidth,matrix:[...original.matrix],...(original.vertical?{vertical:true}:{}),fontSize:original.fontSize,...(original.type3HtmlFontSize!==undefined?{type3HtmlFontSize:original.type3HtmlFontSize}:{}),...(original.type3FontSize!==undefined?{type3FontSize:original.type3FontSize,type3AdvanceWidth:original.type3AdvanceWidth}:{}),fontName:options.retainFontNames?original.fontName:'',color:{...original.color},
        ...(options.retainFontNames&&original.storedFontName?{storedFontName:{...original.storedFontName}}:{}),
        ...(original.actualTextSpan!==undefined?{actualTextSpan:original.actualTextSpan}:{}),
        ...(original.actualText!==undefined?{actualText:original.actualText}:{}),...(original.storedActualText?{storedActualText:{...original.storedActualText}}:{}),...(original.mcid!==undefined?{mcid:original.mcid}:{}),...(original.clipRect?{clipRect:[...original.clipRect]}:{})};
      if(pending&&pending.mcid===glyph.mcid&&await sameReplacement(pending,glyph,signal)){pending={...pending,bbox:mergeBBox(pending.bbox,glyph.bbox),advanceWidth:pending.advanceWidth+glyph.advanceWidth};continue;}
      if(pending)yield* stage(pending);pending=undefined;
      if(glyph.actualText!==undefined||glyph.storedActualText)pending=glyph;else yield* stage(glyph);
    }
    if(pending)yield* stage(pending);
  }
  // Records contain only fixed geometry, a two-unit prefix and stored text
  // references. Keep at most 64 decoded records, independent of document size.
  const decoded = new Map<number, PdfTextGlyph & PdfTextRunGlyph>();
  async function read(position:number){
    signal.throwIfAborted();
    let glyph = decoded.get(position);
    if (glyph) decoded.delete(position);
    else {
      glyph = (await readTextGlyphRecord(backing,position,signal)).value;
      if (decoded.size === 64) decoded.delete(decoded.keys().next().value!);
    }
    decoded.set(position,glyph);
    return glyph;
  }
  const global=await PdfTextRecordOrder.create(records(),async(left,right)=>{
    return order.compare(await read(left), await read(right));
  },storage,options);
  if(type3&&horizontal&&options.wordBreakThreshold===undefined){
    let failed=false;
    try{
      const base=backing.allocate(0),buffer=new Uint8Array(TYPE3_WORD_BYTES),view=new DataView(buffer.buffer);let count=0,work=0,lastYield=performance.now();
      const program=type3WordOrder(firstRecord,options.fixedPitch);let reply:Type3OrderReply;
      for(let step=program.next();!step.done;step=program.next(reply)){
        // The operation ceiling also yields on runtimes whose clock freezes between I/O.
        signal.throwIfAborted();if(++work%64===0&&(work%1024===0||performance.now()-lastYield>=8)){await new Promise<void>(resolve=>setTimeout(resolve,0));signal.throwIfAborted();lastYield=performance.now();}
        const request=step.value;reply=undefined;
        if(request.kind==='glyph'){const record=await readTextGlyphRecord(backing,request.position,signal);reply={glyph:record.value,next:record.next};}
        else if(request.kind==='read'){
          const bytes=await backing.read(base+request.index*TYPE3_WORD_BYTES,TYPE3_WORD_BYTES,{signal}),data=new DataView(bytes.buffer,bytes.byteOffset,TYPE3_WORD_BYTES);
          reply=Array.from({length:TYPE3_WORD_BYTES/8},(_,i)=>data.getFloat64(i*8)) as Type3Word;
        }else if(request.kind==='write'){
          if(request.index===count){backing.allocate(TYPE3_WORD_BYTES);count++;}
          request.word.forEach((value,i)=>view.setFloat64(i*8,value));await backing.write(base+request.index*TYPE3_WORD_BYTES,buffer,{signal});
        }else{
          let first=true;
          for(let position=request.first;position!==request.end;){
            const record=await readTextGlyphRecord(backing,position,signal);
            yield {...record.value,recordPosition:position,lineStart:first&&request.lineStart,wordStart:first&&request.wordStart};first=false;position=record.next;
          }
        }
      }
    }catch(error){failed=true;throw error;}finally{await global.close().catch(error=>{if(!failed)throw error;});}
    return;
  }
  const cursor=global.values();let failed=false;
  try{
    let next=await cursor.next(),pending=next.done?undefined:{position:next.value,glyph:await read(next.value)};
    let groups=0;
    while(pending){signal.throwIfAborted();if(++groups%64===0){await new Promise<void>(resolve=>setTimeout(resolve,0));signal.throwIfAborted();}const reference=pending.glyph;
      // Always consume the seed, including degenerate geometry that is not on its own line.
      // Also check neighbors so a large seed cannot bridge separate small-text rows.
      async function* group(){let previous=reference;do{previous=pending!.glyph;yield pending!.position;next=await cursor.next();pending=next.done?undefined:{position:next.value,glyph:await read(next.value)};}while(pending&&sameTextLine(reference,pending.glyph,false,options.preserveMirroredOrder)&&sameTextLine(previous,pending.glyph,false,options.preserveMirroredOrder));}
      const line=await PdfTextRecordOrder.create(group(),async(left,right)=>compareTextRuns(await read(left), await read(right), options.preserveMirroredOrder),storage,options);let lineFailed=false;
      const output = line.values();
      try {
        let previous: (PdfTextGlyph & PdfTextRunGlyph) | undefined, count = 0, spacing = new PdfTextWordSpacing(options.preserveMirroredOrder);
        async function* emit(): AsyncGenerator<PdfOrderedTextGlyph> {
          let prior: PdfTextGlyph | undefined, first: PdfTextGlyph | undefined, emitted = false;
          for (let i = 0; i < count; i++) {
            const position = await output.next();
            if (position.done) throw new Error("Missing ordered text glyph");
            const glyph = await read(position.value), space = glyph.unicode === ' ' || glyph.unicode === '\t';
            if (!glyph.unicode.length) continue;
            if (!emitted) first = glyph;
            const wordStart = !prior || ((options.mode === 'bbox' || options.splitReversedGlyphs) && (textDirection(prior, options.preserveMirroredOrder).reversed || textDirection(glyph, options.preserveMirroredOrder).reversed)) || textWordBreak(prior, glyph, false, options.wordBreakThreshold, spacing.gap, first, options.preserveMirroredOrder);
            if (prior && (wordStart || space)) first = undefined;
            yield { ...glyph, recordPosition:position.value, lineStart: !emitted, wordStart };
            emitted = true;
            if (!space || options.preserveSpaces) prior = glyph;
          }
        }
        // Two cursors over the immutable order measure each subline before
        // emission without collecting its glyphs or allocating more storage.
        for await (const position of line.values()) {
          const glyph = await read(position), space = glyph.unicode === ' ' || glyph.unicode === '\t';
          const gap = previous ? textDirection(glyph, options.preserveMirroredOrder).along - textDirection(previous, options.preserveMirroredOrder).along - textDirection(previous, options.preserveMirroredOrder).advance : 0;
          // A wider block spacing must not bridge separate lines across a gutter.
          // Match buffered extraction: compact source spaces within one run
          // must not create a recurring column gutter in logical output.
          if (previous && !space && ((previous.run !== glyph.run && gap < -Math.min(Math.abs(previous.fontSize), Math.abs(glyph.fontSize)) * 0.2) || (options.mode !== 'bbox' && gap > Math.max(Math.abs(previous.fontSize), Math.abs(glyph.fontSize)) * Math.min(options.colSpacing ?? (options.mode === 'logical' && previous.run === glyph.run ? 1.5 : 0.7), 1.5)))) {
            yield* emit(); count = 0; spacing = new PdfTextWordSpacing(options.preserveMirroredOrder);
          }
          count++;
          if (glyph.unicode.length && options.wordBreakThreshold === undefined) spacing.observe(glyph);
          if (!space || options.preserveSpaces) previous = glyph;
        }
        yield* emit();
      }catch(error){lineFailed=true;throw error;}finally{await output.return();await line.close().catch(error=>{if(!lineFailed)throw error;});}
    }
  }catch(error){failed=true;throw error;}finally{const results=await Promise.allSettled([cursor.return(),global.close()]);if(!failed)for(const result of results)if(result.status==='rejected')await Promise.reject(result.reason);}
}
