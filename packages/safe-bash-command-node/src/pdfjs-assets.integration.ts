import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { createMemoryFuseFileSystem, toByteSource, type FuseFileSystem } from '@poe-code/safe-fs/core';
import { mkdirFusePath, writeFuseFile } from '@poe-code/safe-fs/runtime-core';
import { baseline } from '@poe-platform/safe-bash-node-libraries';
import { createNodeCommand } from './index.js';

for(const fileLimit of [undefined,1024]) {
test('PDF.js prepared standard fonts obey the virtual file budget '+(fileLimit??'default'),async()=>{
  const require=createRequire(new URL('../../safe-bash-node-libraries/package.json',import.meta.url));
  const font=await readFile(join(dirname(require.resolve('pdfjs-dist/package.json')),'standard_fonts/LiberationSans-Regular.ttf'));
  const memory=createMemoryFuseFileSystem();let stdout='',stderr='',fontReadBytes=0;
  try {
    await mkdirFusePath(memory,'/fonts');await writeFuseFile(memory,'/fonts/LiberationSans-Regular.ttf',font);
    const fs=new Proxy(memory,{get(target,key){
      if(key==='read')return async(...args:Parameters<FuseFileSystem['read']>)=>{const bytes=await target.read(...args);fontReadBytes+=bytes.length;return bytes;};
      const value=Reflect.get(target,key);return typeof value==='function'?value.bind(target):value;
    }});
    const result=await createNodeCommand({libraries:baseline,limits:fileLimit===undefined?undefined:{fileBytes:fileLimit}}).execute({
      command:'node',args:['--input-type=module','-e',`
        import {PDFDocument} from 'pdf-lib';import {getDocument} from 'pdfjs-dist';
        const source=await PDFDocument.create();source.addPage([300,200]).drawText('Prepared standard font',{x:20,y:100});
        const task=getDocument({data:await source.save(),standardFontDataUrl:'/fonts/'});
        const document=await task.promise,page=await document.getPage(1);
        console.log((await page.getTextContent()).items.map(item=>item.str).join(' '));
        const operators=await page.getOperatorList();if(!operators.fnArray.length)throw new Error('missing page operators');
        await task.destroy();
      `],fs,cwd:'/',env:{},signal:new AbortController().signal,stdin:toByteSource(''),
      stdout:{async write(bytes){stdout+=new TextDecoder().decode(bytes);}},stderr:{async write(bytes){stderr+=new TextDecoder().decode(bytes);}},
    });
    if(fileLimit!==undefined) {
      assert.equal(result.exitCode,1);assert.match(stderr,/file limit exceeded/);assert.equal(fontReadBytes,0);
    } else {
      assert.equal(result.exitCode,0,stderr);assert.equal(stdout,'Prepared standard font\n');
      assert.equal(fontReadBytes,font.length,'PDF.js did not read the prepared font: '+stderr);
      assert.doesNotMatch(stderr,/standardFontDataUrl|Unable to load font|Cannot access the `require` function/);
    }
  } finally {await memory.destroy();}
});

}

test('PDF.js decodes Japanese CID text using prepared binary CMaps',async()=>{
  const require=createRequire(new URL('../../safe-bash-node-libraries/package.json',import.meta.url));
  const directory=dirname(require.resolve('pdfjs-dist/package.json'));
  const memory=createMemoryFuseFileSystem();let stdout='',stderr='',bytesRead=0,assetBytes=0;
  try {
    await mkdirFusePath(memory,'/cmaps');
    for(const name of ['90ms-RKSJ-H.bcmap','Adobe-Japan1-UCS2.bcmap']) {
      const bytes=await readFile(join(directory,'cmaps',name));assetBytes+=bytes.length;await writeFuseFile(memory,'/cmaps/'+name,bytes);
    }
    const fs=new Proxy(memory,{get(target,key){
      if(key==='read')return async(...args:Parameters<FuseFileSystem['read']>)=>{const bytes=await target.read(...args);bytesRead+=bytes.length;return bytes;};
      const value=Reflect.get(target,key);return typeof value==='function'?value.bind(target):value;
    }});
    const result=await createNodeCommand({libraries:baseline}).execute({
      command:'node',args:['--input-type=module','-e',`
        const {PDFDocument,PDFName,PDFString}=require('pdf-lib');
        const pdf=await PDFDocument.create(),context=pdf.context,page=pdf.addPage([300,200]);
        const descriptor=context.register(context.obj({Type:'FontDescriptor',FontName:'HeiseiMin-W3',Flags:4,FontBBox:[-123,-257,1001,910],Ascent:880,Descent:-120,CapHeight:700,StemV:80}));
        const cid=context.register(context.obj({Type:'Font',Subtype:'CIDFontType0',BaseFont:'HeiseiMin-W3',CIDSystemInfo:{Registry:PDFString.of('Adobe'),Ordering:PDFString.of('Japan1'),Supplement:2},FontDescriptor:descriptor,DW:1000}));
        const font=context.register(context.obj({Type:'Font',Subtype:'Type0',BaseFont:'HeiseiMin-W3',Encoding:'90ms-RKSJ-H',DescendantFonts:[cid]}));
        page.node.set(PDFName.of('Resources'),context.obj({Font:{F1:font}}));
        page.node.addContentStream(context.register(context.flateStream('BT /F1 24 Tf 20 100 Td <93FA967B8CEA> Tj ET')));
        const task=require('pdfjs-dist').getDocument({data:await pdf.save(),cMapUrl:'/cmaps/',cMapPacked:true});
        const document=await task.promise;
        console.log((await (await document.getPage(1)).getTextContent()).items.map(item=>item.str).join(' '));
        await task.destroy();
      `],fs,cwd:'/',env:{},signal:new AbortController().signal,stdin:toByteSource(''),
      stdout:{async write(bytes){stdout+=new TextDecoder().decode(bytes);}},stderr:{async write(bytes){stderr+=new TextDecoder().decode(bytes);}},
    });
    assert.equal(result.exitCode,0,stderr);assert.equal(stdout,'日本語\n');
    assert.equal(bytesRead,assetBytes,'PDF.js did not read both CMaps: '+stderr);
    assert.doesNotMatch(stderr,/Unable to load CMap|cMapUrl/);
  } finally {await memory.destroy();}
});

test('PDF.js reads a virtual file URL through its ordinary Node stream reader',async()=>{
  const fs=createMemoryFuseFileSystem();let stdout='',stderr='';
  try {
    const result=await createNodeCommand({libraries:baseline}).execute({
      command:'node',args:['--input-type=module','-e',`
        const {PDFDocument}=require('pdf-lib'),{getDocument}=require('pdfjs-dist'),fs=require('fs');
        const pdf=await PDFDocument.create();pdf.addPage([300,200]).drawText('PDF.js virtual file',{x:20,y:100});
        fs.writeFileSync('/café #.pdf',await pdf.save());
        for(const url of [new URL('file:///caf%C3%A9%20%23.pdf'),'/café #.pdf','./café #.pdf']){
          const task=getDocument({url});const document=await task.promise;
          console.log((await (await document.getPage(1)).getTextContent()).items.map(item=>item.str).join(' '));
          await task.destroy();
        }
      `],fs,cwd:'/',env:{},signal:new AbortController().signal,stdin:toByteSource(''),
      stdout:{async write(bytes){stdout+=new TextDecoder().decode(bytes);}},stderr:{async write(bytes){stderr+=new TextDecoder().decode(bytes);}},
    });
    assert.equal(result.exitCode,0,stderr);assert.equal(stdout,'PDF.js virtual file\n'.repeat(3));
  } finally {await fs.destroy();}
});

test('PDF.js ranged file reading closes cancelled streams and reports invalid virtual documents',async()=>{
  const memory=createMemoryFuseFileSystem();let stdout='',stderr='',released=0,opened=0;
  const fs=new Proxy(memory,{get(target,key){
    if(key==='open')return async(...args:Parameters<FuseFileSystem['open']>)=>{const handle=await target.open(...args);opened++;return handle;};
    if(key==='create')return async(...args:Parameters<NonNullable<FuseFileSystem['create']>>)=>{const entry=await target.create!(...args);opened++;return entry;};
    if(key==='release')return async(...args:Parameters<FuseFileSystem['release']>)=>{released++;return target.release(...args);};
    const value=Reflect.get(target,key);return typeof value==='function'?value.bind(target):value;
  }});
  try {
    const result=await createNodeCommand({libraries:baseline,limits:{operations:30000}}).execute({
      command:'node',args:['--input-type=module','-e',`
        const {PDFDocument}=require('pdf-lib'),{getDocument}=require('pdfjs-dist'),fs=require('fs');
        const pdf=await PDFDocument.create();for(let i=0;i<20;i++)pdf.addPage([300,200]).drawText('Ranged page '+i,{x:20,y:100});
        fs.writeFileSync('/ranged.pdf',await pdf.save({useObjectStreams:false}));
        const task=getDocument({url:'/ranged.pdf',rangeChunkSize:1024,disableStream:true,disableAutoFetch:true});
        const document=await task.promise;
        console.log(document.numPages,(await (await document.getPage(20)).getTextContent()).items.map(item=>item.str).join(' '));
        await task.destroy();
        fs.writeFileSync('/invalid.pdf','invalid PDF bytes');
        for(const [url,name]of [['/missing.pdf','ResponseException'],['/invalid.pdf','InvalidPDFException']]){
          const invalid=getDocument({url});
          try{await invalid.promise;throw new Error('accepted invalid document');}catch(error){if(error.name!==name)throw error;console.log(error.name);}
          finally{await invalid.destroy();}
        }
        const recovered=getDocument({url:'/ranged.pdf'});console.log((await recovered.promise).numPages);await recovered.destroy();
      `],fs,cwd:'/',env:{},signal:new AbortController().signal,stdin:toByteSource(''),
      stdout:{async write(bytes){stdout+=new TextDecoder().decode(bytes);}},stderr:{async write(bytes){stderr+=new TextDecoder().decode(bytes);}},
    });
    assert.equal(result.exitCode,0,stderr);assert.equal(stdout,'20 Ranged page 19\nResponseException\nInvalidPDFException\n20\n');
    assert.ok(opened>4,'Expected multiple ranged streams, opened '+opened);assert.equal(released,opened);
  } finally {await memory.destroy();}
});
