import {expect,it,vi} from 'vitest';
import {PagedStorage} from '@poe-code/safe-fs/storage';
import {PdfMemoryBudget} from '../memory-budget.js';
import {logicalTextGlyphs} from './logical-text-glyphs.js';
import {orderedTextGlyphs,type PdfOrderedTextGlyph} from './ordered-text-glyphs.js';
import {createMemoryFuseFileSystem} from '@poe-code/safe-fs';
import {mkdirFusePath,readFuseDirectory} from '@poe-code/safe-fs/runtime-core';
import * as records from '../content/stored-record.js';
import {PdfRawTextIndex} from './raw-text-index.js';
import type {PdfPlacedGlyph} from '../ast.js';

it.each([16,128])('does not generically serialize any of %i logical glyphs',async count=>{
  const append=vi.spyOn(records,'appendStoredRecord');
  const fs=createMemoryFuseFileSystem();await mkdirFusePath(fs,'/scratch');
  const glyphs:PdfPlacedGlyph[]=Array.from({length:count},(_,i)=>({unicode:'a',charCode:97,bbox:[i*5,0,i*5+5,10],baselineY:0,advanceWidth:5,matrix:[1,0,0,1,i*5,0],fontSize:10,fontName:'Helvetica',color:{r:0,g:0,b:0}}));
  try{
    const index=await PdfRawTextIndex.create(glyphs,{fs,directory:'/scratch'},{mode:'logical',retainFontNames:true});
    try{
      let text='';
      for await(const block of index.blocks())for await(const line of block.lines())for await(const word of line.words())for await(const part of word.text())text+=part;
      expect(text).toBe('a'.repeat(count));
      expect(append).toHaveBeenCalledTimes(1); // Only the line geometry uses the generic codec.
      expect(append.mock.calls.filter(([,value])=>value!==null&&typeof value==='object'&&'unicode' in value)).toHaveLength(0);
    }finally{await index.close();}
    expect(await readFuseDirectory(fs,'/scratch')).toEqual([]);
  }finally{append.mockRestore();}
});

it('preserves stored glyph metadata and original links when adding logical order',async()=>{
  const fs=createMemoryFuseFileSystem();await mkdirFusePath(fs,'/scratch');
  const memoryBudget=new PdfMemoryBudget(1024*1024),storage={fs,directory:'/scratch',memoryBudget};
  const signal=new AbortController().signal,backing=new PagedStorage({fs,cwd:'/scratch',env:{},signal,memoryBudget});
  const glyphs:PdfPlacedGlyph[]=Array.from({length:128},(_,i)=>({unicode:i%2?'ab':'😀',charCode:i,bbox:[i*10,0,i*10+10,10],baselineY:0,advanceWidth:10,matrix:[1,0,0,1,i*10,0],fontSize:10,fontName:'Helvetica',color:{r:0.25,g:0.5,b:0.75}}));
  const originals:Array<{glyph:PdfOrderedTextGlyph;bytes:Uint8Array}>=[];
  async function* input(){for await(const glyph of orderedTextGlyphs(glyphs,backing,storage,{retainFontNames:true})){
    originals.push({glyph,bytes:await backing.read(glyph.recordPosition,230)});yield glyph;
  }}
  try{
    const output:PdfOrderedTextGlyph[]=[];
    for await(const glyph of logicalTextGlyphs(input(),backing,storage))output.push(glyph);
    expect(output).toEqual(originals.map(({glyph})=>glyph));
    for(const {glyph,bytes} of originals)expect(await backing.read(glyph.recordPosition,230)).toEqual(bytes);
  }finally{await backing.close();}
  expect(memoryBudget.liveBytes).toBe(0);expect(await readFuseDirectory(fs,'/scratch')).toEqual([]);
  await fs.destroy();
});

it.each(['build','replay','return'] as const)('retires logical ordering storage after %s interruption',async phase=>{
  const fs=createMemoryFuseFileSystem();await mkdirFusePath(fs,'/scratch');
  const memoryBudget=new PdfMemoryBudget(1024*1024),storage={fs,directory:'/scratch',memoryBudget};
  const controller=new AbortController(),signal=controller.signal,reason=new Error('stop logical order');
  const backing=new PagedStorage({fs,cwd:'/scratch',env:{},signal,memoryBudget});
  const glyphs:PdfPlacedGlyph[]=Array.from({length:128},(_,i)=>({unicode:'a',charCode:97,bbox:[i*5,0,i*5+5,10],baselineY:0,advanceWidth:5,matrix:[1,0,0,1,i*5,0],fontSize:10,fontName:'Helvetica',color:{r:0,g:0,b:0}}));
  let closed=false;
  async function* input(){try{let count=0;for await(const glyph of orderedTextGlyphs(glyphs,backing,storage,{signal})){
    yield glyph;if(phase==='build'&&++count===2)controller.abort(reason);
  }}finally{closed=true;}}
  const output=logicalTextGlyphs(input(),backing,storage,{signal});
  try{
    if(phase==='build')await expect(output.next()).rejects.toBe(reason);
    else{
      expect((await output.next()).done).toBe(false);
      if(phase==='replay'){controller.abort(reason);await expect(output.next()).rejects.toBe(reason);}
      else await output.return();
    }
  }finally{await output.return();await backing.close();}
  expect(closed).toBe(true);expect(memoryBudget.liveBytes).toBe(0);
  expect(await readFuseDirectory(fs,'/scratch')).toEqual([]);await fs.destroy();
});
