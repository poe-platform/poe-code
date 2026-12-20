import { PdfMemoryBudget } from "../memory-budget.js";
import { materializeResourceValue, readPdfDictionaryValue } from "../content/stored-dictionary.js";
import { StoredFontEncoding } from "./stored-encoding.js";
import { readStoredItems, readStoredRecord } from "../content/stored-record.js";
import { cosArray, cosName } from "../ast.js";
import { parseStoredType1Font } from "./stored-type1.js";
import { parseStoredCffFont } from "./stored-cff.js";
import { parseStoredTrueTypeFont } from "./stored-truetype.js";
import { cosNumber } from "../ast.js";
import {parseStoredCMap} from "./stored-cmap.js";
import {CosRangeLexer} from "../cos/lexer.js";
import {parseCharacterCMapSteps,parseToUnicodeCMapSteps} from "./cmap.js";
import type { PdfCosDict, PdfCosRef, PdfCosStream, PdfPixelStorage } from "../ast.js";
import type { PdfIndexStorage } from "../cos/object-index.js";
import { PdfError } from "../errors.js";
import type { PdfRetainedReader } from "../retained-reader.js";
import { PdfFileSource } from "../source.js";
import { PdfFontAllocation, type PdfFontAllocationOptions } from "./memory.js";
import { resolvePageFontsSteps, type FontResolutionResult, type ResolvedPageFont } from "./resolve.js";

export interface PdfRetainedFontOptions extends PdfFontAllocationOptions {
  /** Caller-owned resource backing, retained for the returned font lifetime. */
  readonly resourceStorage?: PdfPixelStorage;
  readonly maxStagingBytes?: number;
  readonly chunkBytes?: number;
  readonly signal?: AbortSignal;
}

/** Resolve one font without loading the document or unrelated font programs.
 * Font programs and glyph scratch retain caller resource backing.
 * The caller owns font lifetime. */
export async function resolveRetainedFont(document: PdfRetainedReader, storage: PdfIndexStorage,
  resources: PdfCosDict | undefined, name: string, options: PdfRetainedFontOptions = {}): Promise<ResolvedPageFont | undefined> {
  const chunkBytes = options.chunkBytes ?? 65536;
  if (!Number.isSafeInteger(chunkBytes) || chunkBytes < 1) throw new RangeError("Invalid font chunkBytes");
  const maxStagingBytes = options.maxStagingBytes ?? Infinity;
  if (maxStagingBytes !== Infinity && (!Number.isSafeInteger(maxStagingBytes) || maxStagingBytes < 0)) throw new RangeError("Invalid font maxStagingBytes");
  const { signal } = options;
  const allocation = new PdfFontAllocation({ ...options, onAllocation(bytes) { signal?.throwIfAborted(); return options.onAllocation?.(bytes); } });
  signal?.throwIfAborted();
  allocation.admit(1024);
  const identities = new WeakMap<PdfCosStream, PdfCosRef>();
  const steps = resolvePageFontsSteps(document.crossReference.rootRef, resources, name, { onAllocation: bytes => allocation.admit(bytes), ...(options.resourceStorage?{resourceStorage:options.resourceStorage}:{}), ...(signal?{signal}:{}) });
  let step = steps.next(); let requests = 0, yieldedAt = -Infinity, yieldedAfter = 0;
  try {
    while (!step.done) {
      signal?.throwIfAborted();
      if (++requests % 32 === 0 && (requests - yieldedAfter >= 512 || performance.now() - yieldedAt >= 8)) {
        await new Promise<void>(resolve => setTimeout(resolve, 0));
        yieldedAt = performance.now(); yieldedAfter = requests; signal?.throwIfAborted();
      }
      let value: FontResolutionResult;
      if (step.value.kind === "resolve") {
        const retained = await document.lookup(step.value.node, options.resourceStorage ? {dictionaryStorage:options.resourceStorage,deferDictionaryValues:true,deferArrayValues:true,containerStorage:options.resourceStorage,stringStorage:options.resourceStorage,storedDictionaryKeys:["Font","XObject","Properties"],storedDictionaryPaths:[["Resources","*"]],storeRootDictionary:step.value.storeRootDictionary ?? false,arrayStorage:options.resourceStorage,storedArrayKeys:["Widths","W","W2","Differences"],storeRootArray:step.value.storeRootArray ?? false} : {}, step.value.arrayPathPrefix);
        value = retained ? (options.resourceStorage && (step.value.storeRootDictionary || step.value.storeRootArray) ? retained.value : await materializeResourceValue(retained.value,signal)) : undefined;
        if (retained?.stream) {
          if (retained.value.kind !== "dict" || !retained.reference) throw new PdfError("E_PARSE", "Font stream has no retained identity");
          allocation.admit(256);
          const stream: PdfCosStream = { kind: "stream", dict: retained.value, rawBytes: new Uint8Array() };
          identities.set(stream, retained.reference); value = stream;
        }
      } else if (step.value.kind === "dictionary-value") {
        value = await readPdfDictionaryValue(step.value.dict, step.value.key, signal, {preserveDeferred:true});
      } else if (step.value.kind === "dictionary-entry") {
        const record = await readStoredRecord<import("../ast.js").PdfDictEntry>(step.value.entries.storage, step.value.position, signal);
        value = cosArray([record.value.key, record.value.value, cosNumber(record.next)]);
      } else if(step.value.kind==="font-encoding") {
        const array=step.value.array;
        value=await StoredFontEncoding.create(()=>array.storedItems?readStoredItems<import("../ast.js").PdfCosNode>(array.storedItems,signal):array.items,options.resourceStorage!,{onAllocation:bytes=>allocation.admit(bytes),...(signal?{signal}:{})});
      } else if(step.value.kind==="font-label") {
        const label=await step.value.lookup(step.value.code);value=label===undefined?undefined:cosName(label);
      } else if(step.value.kind==="array-item") {
        const record = await readStoredRecord<import("../ast.js").PdfCosNode>(step.value.items.storage, step.value.position, signal);
        value = cosArray([record.value, cosNumber(record.next)]);
      } else if(step.value.kind==="font-width-set") {
        await step.value.widths.set(step.value.first,step.value.width,step.value.last);
        value=undefined;
      } else if(step.value.kind==="truetype-map") {
        value=cosNumber(step.value.name!==undefined?await step.value.font.findGlyphName(step.value.name):await step.value.font.getGlyphId(step.value.code!));
      } else {
        const reference = identities.get(step.value.stream);
        if (!reference) throw new PdfError("E_CAPABILITY", "Font stream is not backed by the retained document");
        // Admit actual resident/spool buffers once, and retire them with the source.
        const stagingMemory = new PdfMemoryBudget(Infinity, { reserve: bytes => allocation.reserve(bytes, storage.memoryBudget) });
        let staged: PdfFileSource | undefined; let failed = false;
        let malformed: PdfError | undefined;
        async function* decoded() {
          try { yield* document.objects.decodeStream(reference!.objectNumber, reference!.generationNumber); }
          catch (error) { if (error instanceof PdfError && error.code === "E_PARSE") malformed = error; throw error; }
        }
        try {
          staged = await PdfFileSource.fromDecodedStream(storage.fs, storage.directory,
            decoded(),
            { memoryBudget: stagingMemory, chunkBytes, maxInputBytes: maxStagingBytes, ...(signal ? { signal } : {}) });
          if(step.value.purpose==="cid-map"&&options.resourceStorage){
            allocation.admit(64);
            const storage=options.resourceStorage,position=storage.allocate(staged.size);let offset=0;
            for await(const bytes of staged.stream(0,staged.size,signal)){await storage.write(position+offset,bytes,signal?{signal}:undefined);offset+=bytes.length;}
            value={storage,position,byteLength:staged.size};
          }else if(step.value.purpose==="unicode-cmap"||step.value.purpose==="encoding-cmap"){
            const input=staged;let readFailure:{reason:unknown}|undefined;
            const backing=options.resourceStorage;
            const mapStorage:PdfPixelStorage|undefined=backing?{
              allocate(length){try{return backing.allocate(length);}catch(reason){readFailure={reason};throw reason;}},
              async read(position,length,selected){try{return await backing.read(position,length,selected);}catch(reason){readFailure={reason};throw reason;}},
              async write(position,bytes,selected){try{await backing.write(position,bytes,selected);}catch(reason){readFailure={reason};throw reason;}},
            }:undefined;
            const lexer=new CosRangeLexer({size:input.size,chunkBytes:input.chunkBytes,async read(position,length,selected){try{return await input.read(position,length,selected);}catch(reason){readFailure={reason};throw reason;}}},{onTokenAllocation:bytes=>allocation.admit(bytes),...(signal?{signal}:{})});
            const program=step.value.purpose==="unicode-cmap"?parseToUnicodeCMapSteps({onAllocation:bytes=>allocation.admit(bytes)}):parseCharacterCMapSteps({onAllocation:bytes=>allocation.admit(bytes)});
            try{if(mapStorage)value=await parseStoredCMap(()=>lexer.nextToken(),mapStorage,{unicode:step.value.purpose==="unicode-cmap",onAllocation:bytes=>allocation.admit(bytes),...(signal?{signal}:{})});
            else {let parsed=program.next(),tokens=0;while(!parsed.done){signal?.throwIfAborted();if(++tokens%256===0){await new Promise<void>(resolve=>setTimeout(resolve,0));signal?.throwIfAborted();}parsed=program.next(await lexer.nextToken());}value=parsed.value;}}
            catch(error){
              signal?.throwIfAborted();allocation.rethrowAllocationFailure(error);
              if(readFailure&&Object.is(readFailure.reason,error))throw error;
              step=steps.throw(error);continue;
            }
            finally{program.return(undefined as never);}
          }else{
            if((step.value.purpose==="truetype" || step.value.purpose==="cff" || step.value.purpose==="type1") && options.resourceStorage){
              const backing=options.resourceStorage,position=backing.allocate(staged.size);let offset=0;
              for await(const bytes of staged.stream(0,staged.size,signal)){await backing.write(position+offset,bytes,signal?{signal}:undefined);offset+=bytes.length;}
              if(step.value.purpose==="type1"){
                value=await parseStoredType1Font({storage:backing,position,byteLength:staged.size},step.value.type1Properties!,{...(step.value.storedEncoding?{glyphName:step.value.storedEncoding.glyphName}:{}),onAllocation:bytes=>allocation.admit(bytes),...(signal?{signal}:{})});
                step=steps.next(value);continue;
              }
              if(step.value.purpose==="cff"){
                value=await parseStoredCffFont({storage:backing,position,byteLength:staged.size},step.value.encodingName,step.value.storedEncoding?{get:step.value.storedEncoding.glyphName}:step.value.differences??new Map(),{composite:step.value.composite??false,onAllocation:bytes=>allocation.admit(bytes),...(signal?{signal}:{})});
                step=steps.next(value);continue;
              }
              const font=await parseStoredTrueTypeFont({storage:backing,position,byteLength:staged.size},{onAllocation:bytes=>allocation.admit(bytes),...(signal?{signal}:{})});
              if(font){step=steps.next(font);continue;}
            }
            allocation.admit(staged.size);
            value = new Uint8Array(staged.size);
            let offset = 0;
            for await (const bytes of staged.stream(0, staged.size, signal)) { value.set(bytes, offset); offset += bytes.length; }
          }
        } catch (error) {
          failed = true;
          if (malformed && error === malformed) { step = steps.throw(error); continue; }
          throw error;
        }
        finally {
          try { await staged?.close(); }
          catch (error) { if (!failed) await Promise.reject(error); }
          finally { stagingMemory.close(); }
        }
      }
      signal?.throwIfAborted();
      step = steps.next(value);
    }
    return step.value.get(name);
  } finally { if (!step.done) steps.return(new Map()); }
}
