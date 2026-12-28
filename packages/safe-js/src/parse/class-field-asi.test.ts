import {expect,it} from 'vitest';
import {parseSourceModule} from './parser.js';

it.each(['g\\u0065t','s\\u0065t'].flatMap(word=>[false,true].map(compactAst=>({word,compactAst}))))(
  'parses escaped $word fields before methods (compact=$compactAst)',({word,compactAst})=>{
    const result=parseSourceModule(`class C {${word}\na(){return 1}static ${word}\nb(){return 2}}`,'test.js',undefined,{compactAst});
    const node=result.module.body[0];
    expect(node.type).toBe('ClassDeclaration');
    if(node.type!=='ClassDeclaration')throw new Error('Expected class');
    expect(node.body.body.map(element=>element.type==='StaticBlock'?null:[element.type,element.static,element.computed?'computed':element.key.type==='Identifier'?element.key.name:'other']))
      .toEqual([['PropertyDefinition',false,word.startsWith('g')?'get':'set'],['MethodDefinition',false,'a'],['PropertyDefinition',true,word.startsWith('g')?'get':'set'],['MethodDefinition',false,'b']]);
  });

it.each(['g\\u0065t','s\\u0065t'].flatMap(word=>[false,true].map(compactAst=>({word,compactAst}))))(
  'rejects escaped $word as an accessor modifier (compact=$compactAst)',({word,compactAst})=>{
    expect(()=>parseSourceModule(`class C {${word} a(){}}`,'test.js',undefined,{compactAst})).toThrow();
  });
