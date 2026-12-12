import {expect,it,vi} from 'vitest';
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
