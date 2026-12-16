import {expect, it} from 'vitest';
import {createMemoryFuseFileSystem} from '@poe-code/safe-fs';
import {mkdirFusePath, readFuseDirectory, writeFuseFile} from '@poe-code/safe-fs/runtime-core';
import {PagedStorage} from '@poe-code/safe-fs/storage';
import {PdfDocument} from '../document.js';
import {PdfRetainedDocument} from '../retained-document.js';
import {PdfFileSource} from '../source.js';
import type {PdfPaintOperation} from '../ast.js';
import {canEncodePostscriptPaintSteps, encodePostscriptPaintSteps} from './postscript-paint.js';

it('replays caller-backed clipped paths, affine strokes, dashes and glyph outlines identically', async () => {
 const doc=PdfDocument.create(), page=doc.addPage([40,30]);
 page.setRawContentStream('q 0 0 30 25 re W* n 2 0.2 0.5 1 0 0 cm [3 2] 1 d 2 J 1 j 4 M 2 w 1 0 0 RG 1 1 m 10 5 8 15 12 20 c S Q');
 page.drawText('So', {x:2,y:5,size:8});
 const expected: string[]=[];
 for(const operation of page.evaluateDisplayList().operations!){
  const check=canEncodePostscriptPaintSteps(operation);
  expect(check.next()).toEqual({done:true,value:true});
  for(const chunk of encodePostscriptPaintSteps(operation)){expect(typeof chunk).toBe('string');expected.push(chunk as string);}
 }
 const fs=createMemoryFuseFileSystem();await mkdirFusePath(fs,'/scratch');await writeFuseFile(fs,'/in',doc.save());
 const source=await PdfFileSource.open(fs,'/in'),storage={fs,directory:'/scratch'},retained=await PdfRetainedDocument.open(source,storage);
 const backing=new PagedStorage({fs,cwd:'/scratch',env:{},signal:new AbortController().signal});
 let output='',reads=0;
 try{
  const retainedPage=(await retained.pages().next()).value!;
  for await(const event of retainedPage.evaluateSteps(storage,{imageStorage:backing})){
   if(event.captured)continue;
   for(const chunk of encodePostscriptPaintSteps(event.operation)){
    if(typeof chunk==='string'){expect(chunk.length).toBeLessThan(4096);output+=chunk;}
    else {reads++;await chunk;}
   }
  }
 }finally{await backing.close();await retained.close();await source.close();}
 expect(reads).toBeGreaterThan(0);
 expect(output).toBe(expected.join(''));
 expect(output).toContain('eoclip');
 expect(output).toContain('[2 0.2 0.5 1 0 0] concat');
 expect(output).toContain('[3 2 ] 1 setdash');
 expect(output).toContain('curveto');
 expect(await readFuseDirectory(fs,'/scratch')).toEqual([]);
});

it('requires compositing for transparent pixels and paths, masks and blend modes', () => {
 const image:PdfPaintOperation={kind:'image',value:{name:'I',width:1,height:1,matrix:[1,0,0,1,0,0],colorSpace:'DeviceRGB',bitsPerComponent:8,decodedRgba:new Uint8Array([255,0,0,128])}};
 const path:PdfPaintOperation={kind:'path',value:{segments:[],strokeWidth:1,fillColor:{r:1,g:0,b:0},fillAlpha:0.5}};
 for(const operation of [image,path,{...path,value:{...path.value,fillAlpha:1,blendMode:'Multiply'}}]){
  const check=canEncodePostscriptPaintSteps(operation);let step=check.next();while(!step.done)step=check.next();expect(step.value).toBe(false);
 }
});

it('preserves source image samples and stops on cancellation', () => {
 const operation:PdfPaintOperation={kind:'image',value:{name:'I',width:2,height:1,matrix:[20,0,0,10,3,4],colorSpace:'DeviceRGB',bitsPerComponent:8,decodedRgba:new Uint8Array([255,0,0,255,0,0,255,255])}};
 expect([...encodePostscriptPaintSteps(operation)].join('')).toContain('[20 0 0 10 3 4] concat\n2 1 8 [2 0 0 -1 0 1]\n{currentfile 3 string readhexstring pop} false 3 colorimage\nff00000000ff');
 const controller=new AbortController(),reason=new Error('cancelled');controller.abort(reason);
 expect(()=>[...encodePostscriptPaintSteps(operation,controller.signal)]).toThrow(reason);
 expect(()=>[...canEncodePostscriptPaintSteps(operation,controller.signal)]).toThrow(reason);
});
