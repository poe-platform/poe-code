import { mkdirFusePath } from "@poe-code/safe-fs/runtime-core";
import {cairoPdfLayout} from "./pdf-layout.js";
import {postscriptPageHeader,postscriptPixels} from "./postscript.js";
import {parsePdftoppmArgsSteps} from "./parse.js";
import {drainCooperativeSteps} from "safe-bash-contracts/yield";
import {PagedStorage} from "@poe-code/safe-fs/storage";
import {renderRetainedPagePixels,createRetainedPageCopy,PdfFileSource,PdfRetainedDocument,PdfStagingStorage,PdfMemoryBudget,PdfError,type PdfRetainedPageCopy,type PdfRect} from "@poe-code/pdf-ast";
import type {CommandContext} from "safe-bash-contracts/command";
import {readBytes,writeBytes,type ByteSink} from "safe-bash-contracts/io";
import {resolvePath} from "safe-bash-contracts/path";
import {yieldTurn} from "safe-bash-contracts/yield";
import type {PdftocairoPlan} from "./parse.js";
import {publish} from "./retained.js";

/** Retain document input and stage PDF/PS/EPS output without collecting pages.
 * PDF copies preserve resource identities; PostScript streams rendered page pixels. */
export async function executeRetainedCairoDocument(context:CommandContext,plan:PdftocairoPlan,stdout:ByteSink,signal:AbortSignal,maximum:number):Promise<{exitCode:number}>{
 const memoryBudget=context.memoryBudget?new PdfMemoryBudget(undefined,context.memoryBudget):undefined;
 const directory=resolvePath(context.cwd,context.env.TMPDIR||"/tmp"),storage=new PdfStagingStorage({fs:context.fs,directory,memoryBudget}),encoder=new TextEncoder();
 async function diagnostic(message:string,exitCode:number){if(!plan.quiet)await writeBytes(context.stderr,encoder.encode(message),signal);return {exitCode};}
 let source:PdfFileSource|undefined,document:PdfRetainedDocument|undefined,copy:PdfRetainedPageCopy|undefined,result:PdfFileSource|undefined,failed=false;
 try{
  await mkdirFusePath(context.fs, directory,{recursive:true,signal});const maxInputBytes=Math.min(maximum,context.inputBudget?.maxBytes??Infinity);
  try{
   if(plan.inputPath==="-"){
    async function* input(){let count=0;for await(const bytes of readBytes(context.stdin,signal)){count+=bytes.length;context.inputBudget?.check(count);yield bytes;}}
    source=await PdfFileSource.fromStream(storage.fs,directory,input(),{maxInputBytes,signal,...(memoryBudget?{memoryBudget}:{})});
   }else{const path=resolvePath(context.cwd,plan.inputPath);source=await PdfFileSource.open(context.fs,path,{maxInputBytes,signal,...(memoryBudget?{memoryBudget}:{})});context.inputBudget?.check(source.size);}
  }catch(error){signal.throwIfAborted();if(error instanceof Error&&"code" in error&&error.code==="ENOENT")return await diagnostic(`I/O Error: Couldn't open file '${plan.inputPath}'\n`,1);throw error;}
  let count=0;
  try{document=await PdfRetainedDocument.open(source,storage,{signal,...(plan.password?{password:plan.password}:{})});for await(const ignored of document.pages()){void ignored;count++;await yieldTurn(signal);}}
  catch(error){signal.throwIfAborted();if(!(error instanceof PdfError)||error.code==="E_LIMIT"||error.code==="E_CANCELLED")throw error;return await diagnostic(`PDF Error: ${error.message}\n`,1);}
  const total=count,last=plan.lastPage>0?Math.min(total,plan.lastPage):total;
  if(plan.firstPage>total||plan.firstPage>last)return await diagnostic(`Command Line Error: Wrong page range given: the first page (${plan.firstPage}) can not be after the last page (${last}).\n`,99);
  if(plan.format==="eps"&&plan.firstPage!==last){
   await writeBytes(context.stderr,encoder.encode("EPS files can only contain one page.\n"),signal);
   return {exitCode:99};
  }
  const retained=document;
  async function* selections(){for(let page=plan.firstPage;page<=last;page++){await yieldTurn(signal);if(plan.oddOnly&&page%2===0||plan.evenOnly&&page%2===1)continue;yield {document:retained,indices:[page-1]};}}
  if(plan.format==="pdf"){
  // Cairo creates a new PDF 1.7 document, matching the buffered converter.
  copy=await createRetainedPageCopy(selections(),storage,{signal,version:"1.7",metadataSource:key=>document!.streamInfoValue(key),pageBoxes:(_size,_index,geometry)=>cairoPdfLayout(plan,geometry.mediaBox,geometry.rotation)});
  result=await PdfFileSource.fromStream(storage.fs,directory,copy.chunks(),{signal,...(memoryBudget?{memoryBudget}:{})});
  }else{
   const selected=(page:number)=>page>=plan.firstPage&&page<=last&&!(plan.oddOnly&&page%2===0||plan.evenOnly&&page%2===1);
   let selectedCount=0,firstIndex=0;for(let page=plan.firstPage;page<=last;page++){if(selected(page)){if(!selectedCount)firstIndex=page-1;selectedCount++;}}
   let box:PdfRect|undefined;for await(const page of retained.pages()){if(page.index===firstIndex){const attributes=await page.attributes();box=attributes.mediaBox;if(attributes.rotation===90||attributes.rotation===270)box=[box[1],box[0],box[3],box[2]];break;}}
   if(!box)throw new PdfError("E_CAPABILITY",`Page index out of bounds: ${firstIndex}`);
   const width=plan.hasCrop&&plan.cropW>0?plan.cropW:Math.round(Math.abs(box[2]-box[0])),height=plan.hasCrop&&plan.cropH>0?plan.cropH:Math.round(Math.abs(box[3]-box[1]));
   async function* postscript(){
    yield encoder.encode(`${plan.format==="eps"?"%!PS-Adobe-3.0 EPSF-3.0":"%!PS-Adobe-3.0"}\n%%Creator: @poe-code/pdf-ast (pdftocairo 24.08.0)\n${plan.duplex?"%%Requirements: duplex\n":""}%%BoundingBox: 0 0 ${width} ${height}\n%%Pages: ${selectedCount}\n%%EndComments\n${plan.duplex?"%%BeginSetup\n%%IncludeFeature: *Duplex DuplexNoTumble\n%%EndSetup\n":""}`);
    let ordinal=0;for await(const page of retained.pages()){
     await yieldTurn(signal);if(!selected(page.index+1))continue;
     const raster=await drainCooperativeSteps(parsePdftoppmArgsSteps([...plan.forwardedArgs,"--",plan.inputPath],true),signal);
     if(!("inputPath" in raster))throw new PdfError("E_CAPABILITY","Invalid PostScript rendering options");
     const { dpiX, dpiY } = raster;
     const imageStorage=new PagedStorage({fs:context.fs,cwd:directory,env:{},signal,...(memoryBudget?{memoryBudget}:{})});
     const pageMemory=memoryBudget?new PdfMemoryBudget(undefined,memoryBudget):undefined;
     let pageFailed=false;
     try{
      const bitmap=await renderRetainedPagePixels(page,storage,{dpiX,dpiY,signal,imageStorage,tileSize:256,onAllocation:bytes=>{pageMemory?.reserve(bytes);},
       ...(plan.hasCrop?{cropRect:{x:plan.cropX,y:plan.cropY,width:plan.cropW,height:plan.cropH}}:{})});
      yield encoder.encode(postscriptPageHeader(++ordinal,bitmap.width,bitmap.height,dpiX,dpiY,plan.format==="eps")+"\n");
      let work=0;
      for await(const pixels of bitmap.pixels)for(const chunk of postscriptPixels(pixels)){if(++work%64===0)await yieldTurn(signal);signal.throwIfAborted();yield encoder.encode(chunk);}
      yield encoder.encode("\ngrestore\nshowpage\n");
     }catch(error){pageFailed=true;throw error;}finally{try{await imageStorage.close().catch(error=>{if(!pageFailed)throw error;});}finally{pageMemory?.close();}}
    }
    yield encoder.encode("%%Trailer\n%%EOF\n");
   }
   const producer=postscript();let producerFailed=false;
   try{result=await PdfFileSource.fromStream(storage.fs,directory,producer,{signal,...(memoryBudget?{memoryBudget}:{})});}
   catch(error){producerFailed=true;throw error;}
   finally{await producer.return().catch(error=>{if(!producerFailed)throw error;});}
  }
  const stem=plan.inputPath.toLowerCase().endsWith(".pdf")?plan.inputPath.slice(0,-4):plan.inputPath,raw=plan.positionals[1]??(plan.inputPath==="-"?"-":`${stem}.${plan.format}`),output=raw==="-"||raw.toLowerCase().endsWith(`.${plan.format}`)?raw:`${raw}.${plan.format}`;
  if(output==="-"){for await(const bytes of result.stream(0,result.size,signal))await writeBytes(stdout,bytes,signal);}
  else try{await publish(context,resolvePath(context.cwd,output),result.stream(0,result.size,signal),signal);}
  catch(error){signal.throwIfAborted();if(!(error instanceof Error)||!("code" in error))throw error;await writeBytes(context.stderr,encoder.encode(`Error opening output file ${output}\n`),signal);return {exitCode:2};}
  return {exitCode:0};
 }catch(error){failed=true;throw error;}finally{const results=await Promise.allSettled([result?.close(),copy?.close(),document?.close(),source?.close()]);memoryBudget?.close();if(!failed)for(const result of results)if(result.status==="rejected")await Promise.reject(result.reason);}
}
