import {UnsupportedImageFormat} from "./codecs/unsupported-storage.js";
import {tryPdfDecode} from "./image-pdf.js";
import {imageOutputFormat} from "./output-format.js";
import {encodeStoredImage,isStoredOutputFormat} from "./image-encode.js";
import {prepareRawOutput} from "./codecs/raw-storage.js";
import type {ImageByteSource,ImageByteStorage,StoredRgbaImage} from "./codecs/png-storage.js";
import {decodeRawResource} from "./codecs/resource-storage.js";
import {transformStoredPipeline} from "./ops/storage-pipeline.js";
import {storedImageDecoder} from "./codecs/stored-decoder.js";
import {readImageResource,UnsupportedStoredResource,type ImageResourceInput} from "./image-resources.js";
import {dirname, FsError, type FuseStat} from "@poe-code/safe-fs/contracts";
import {openFuseFile,scopeFuseFileSystem,resolveFusePublicationTarget} from "@poe-code/safe-fs/runtime-core";
import {PagedStorage} from "@poe-code/safe-fs/storage";
import {isStoredImageOperation} from "./ops/storage.js";
import type {SharpInputOptions, OutputEncodeOptions, OutputInfo, ImageAstNode} from "./ast.js";

export interface StoredImageFileInput {
  readonly image: StoredRgbaImage;
  readonly storage: ImageByteStorage;
  /** Optional already encoded snapshot, retained in caller backing. */
  readonly encoded?: { readonly source: ImageByteSource; readonly info: OutputInfo };
  /** Retire this input before publication; enclosing operations may own shared backing. Must be idempotent. */
  close(): Promise<void>;
}

/** Select retained codecs only when the injected filesystem supports safe publication. */
export async function tryImageFile(input: ImageResourceInput | StoredImageFileInput, output: string, options: SharpInputOptions, encoding: OutputEncodeOptions, operations: readonly ImageAstNode[] = [], loadedFiles?:ReadonlyMap<string,Uint8Array>): Promise<OutputInfo | undefined> {
  const retained = input && typeof input === "object" && "image" in input ? input as StoredImageFileInput : undefined;
  if (retained && operations.length) throw new Error("Stored image publication accepts finalized pixels");
  if (retained && !isStoredOutputFormat(imageOutputFormat(retained.image.format,encoding.format))) return undefined;
  if (!operations.every(isStoredImageOperation) || (input===undefined && !options.text && !options.create)) return undefined;
  const inputFile=typeof input==="string" && !options.text && !options.create?input:undefined;
  const supplied = options.filesystem;
  const signal = options.signal ?? new AbortController().signal;
  signal.throwIfAborted();
  if (!supplied) return undefined;
  const fs = scopeFuseFileSystem(supplied,()=>{},signal);
  const io = {signal};
  let handle: Awaited<ReturnType<typeof openFuseFile>> | undefined;
  let handleClosed = false, failed = true;
  let storage: ImageByteStorage | undefined;
  let closeStorage: (()=>Promise<void>) | undefined;
  let stream: AsyncGenerator<Uint8Array> | undefined;
  const cleanup = async (): Promise<void> => {
    let cleanupError: {error:unknown} | undefined;
    try {await stream?.return(undefined);} catch(error) {cleanupError={error};}
    try {await closeStorage?.();} catch(error) {cleanupError??={error};}
    if (handle && !handleClosed) {handleClosed=true; try {await handle.release();} catch(error) {cleanupError??={error};}}
    try {await fs.destroy();} catch(error) {cleanupError??={error};}
    if (!failed && cleanupError) throw cleanupError.error;
  };
  try {
    signal.throwIfAborted();
    if(!fs.publish)throw new FsError("ENOTSUP",{path:output});
    const original=await resolveFusePublicationTarget(fs,output,{...io,followFinal:false});
    const preserveIdentity=original.entry?.attr.type==="symlink";
    const target=preserveIdentity?await resolveFusePublicationTarget(fs,output,io):original;
    const expected=target.entry;
    if(expected && expected.attr.type!=="file")throw new FsError("EINVAL",{path:output});
    if(expected && expected.attr.revision===undefined)throw new FsError("ENOTSUP",{path:output});
    handle=inputFile===undefined?undefined:await openFuseFile(fs,inputFile,{flag:"r",signal});
    let initial:FuseStat|undefined;
    let source:ImageByteSource|undefined,decoder:Awaited<ReturnType<typeof storedImageDecoder>>;
    if(handle && inputFile!==undefined){
    initial = {...await fs.getattr(handle.ino,handle.fh,io)};
    signal.throwIfAborted();
    if (initial.type !== "file" || initial.size < 0n || initial.size > BigInt(Number.MAX_SAFE_INTEGER)) throw new FsError("EINVAL",{path:inputFile});
    if(initial.revision===undefined) throw new FsError("ENOTSUP",{path:inputFile});
    if (handle.ino === expected?.ino) throw new Error("Cannot use same file for input and output");
    source = {
      size: Number(initial.size),
      async read(position,length) {
        const result = new Uint8Array(length);
        for(let offset=0;offset<length;) {
          signal.throwIfAborted();
          const bytes=await fs.read(handle!.ino,handle!.fh,BigInt(position+offset),length-offset,io);
          signal.throwIfAborted();
          if (!(bytes instanceof Uint8Array) || !bytes.length || bytes.length>length-offset) throw new FsError("EIO",{path:inputFile});
          result.set(bytes,offset); offset+=bytes.length;
        }
        return result;
      }
    };
    const raw=options.raw;
    decoder=raw?(source,storage,signal)=>decodeRawResource(source,storage,{...options,raw},signal):await storedImageDecoder(source,signal,options);

    }
    const directory=dirname(output);
    signal.throwIfAborted();
    if(retained){storage=retained.storage;closeStorage=()=>retained.close();}
    else {const owned=new PagedStorage({fs,cwd:options.workingDirectory??directory,env:{},signal});storage=owned;closeStorage=()=>owned.close();}
    let image=retained?retained.image:source?decoder?await decoder(source,storage,signal,options):await tryPdfDecode(source,storage,fs,options.workingDirectory??directory,signal,options):await readImageResource(input as ImageResourceInput,options,fs,storage,signal,loadedFiles);
    if(!image){failed=false;return undefined;}
    const format=imageOutputFormat(image.format,encoding.format);
    if(!isStoredOutputFormat(format)) {failed=false;return undefined;}
    if(handle && initial && inputFile!==undefined){
    const final=await fs.getattr(handle.ino,handle.fh,{...io,expected:initial.revision!});
    signal.throwIfAborted();
    if (initial.size!==final.size) throw new FsError("EAGAIN",{path:inputFile,message:"Image source changed while decoding"});
    handleClosed=true; await handle.release();
    }
    const resources={readImage:(input:Uint8Array|string|undefined,resourceOptions:SharpInputOptions|undefined,resourceSignal:AbortSignal)=>readImageResource(typeof input==="string"?loadedFiles?.get(input)??input:input,resourceOptions,fs,storage!,resourceSignal)};
    image=await transformStoredPipeline(image,storage,operations,signal,resources,options.ignoreIcc===true || !encoding.pngExcludeChunks?.includes("iCCP"));
    if(format==="raw")image=prepareRawOutput(image,operations);
    const backing=storage;
    let complete=false,info:OutputInfo|undefined;
    stream=(async function* () {
      if (retained?.encoded) {
        const {source}=retained.encoded;
        for(let position=0;position<source.size;position+=16384){
          signal.throwIfAborted();
          const length=Math.min(16384,source.size-position),bytes=await source.read(position,length,io);
          if(bytes.length!==length)throw new FsError("EIO",{path:output,message:"Truncated encoded image snapshot"});
          signal.throwIfAborted();
          yield new Uint8Array(bytes);
        }
        info=retained.encoded.info;
      } else {
        const encoded=encodeStoredImage(image,backing,signal,{...encoding,format,outputFilename:output});
        try {while(true){const next=await encoded.next();if(next.done){info=next.value;break;}yield next.value;}}
        finally {await encoded.return(undefined);}
      }
      await closeStorage!();
      complete=true;
    })();
    await fs.publish(target.parent,target.name,stream,{expected:expected?.attr.revision??null,ancestors:target.ancestors,
      ...(expected?.attr.mode===undefined?{}:{mode:expected.attr.mode&0o7777}),preserveIdentity:preserveIdentity&&expected!==undefined,signal});
    if (!complete) throw new FsError("EIO",{path:output,message:"Image publisher returned before consuming output"});
    failed=false;
    return info!;
  } catch(error) {if(error instanceof UnsupportedStoredResource) {failed=false;if(!(error instanceof UnsupportedImageFormat))return undefined;} throw error;} finally {await cleanup();}
}
