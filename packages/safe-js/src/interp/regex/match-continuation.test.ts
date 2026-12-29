import {expect,it} from 'vitest';
import {Budget} from '../budget.js';
import {parseRegex} from './parse.js';
import {createRegexMatchProgress,matchRegex,type RegexMatch,type RegexMatchProgress} from './engine.js';
import {encodeReplayData,decodeReplayData} from '../../snapshot/replay-data.js';
import type {SandboxValue} from '../values.js';

it.each([
 ['(a|ab)c','','abc'],['a+?b','','aaab'],['(a?){3}b','','b'],['(a(b)?)+','','aba'],
 ['(?<x>a|ab)\\k<x>','','abab'],['(?<=(a+))b','','aab'],['(?!(a))b','','b'],
 ['z','u','😀abc'],['[a-z]+','i','aBC'],['[a-z]+','u','abc'],
 ['[[a-z]&&[^aeiou]]+','v','bcd'],['[\\q{ab|a|}]b','v','ab'],
 ['[\\p{RGI_Emoji}--\\q{😀}]','v','👨‍👩‍👧‍👦'],['\\P{ASCII}+','u','😀é'],
 ['(?i:a)(?-i:b)','','Ab'],['a|b','y','xb']
])('resumes matching %s/%s without repeating completed charges', (source,flags,input)=>{
 const pattern=parseRegex(source,flags),budget=new Budget();const expected=matchRegex(pattern,input,0,budget);
 let progress=createRegexMatchProgress(),actual:RegexMatch|null|undefined,steps=0;
 for(let slice=0;slice<2000;slice++){
  const budget=new Budget({maxSteps:1});
  try{actual=matchRegex(pattern,input,0,budget,progress);steps+=budget.stepsUsed;break;}
  catch(error){expect(error).toMatchObject({budget:'steps'});steps+=budget.stepsUsed-1;}
  const saved=JSON.parse(JSON.stringify(encodeReplayData(progress as unknown as SandboxValue)));
  if(slice%11===0)expect(matchRegex(pattern,input,0,undefined,decodeReplayData(saved) as unknown as RegexMatchProgress)).toEqual(expected);
  progress=decodeReplayData(saved) as unknown as RegexMatchProgress;
 }
 expect(actual).toEqual(expected);expect(steps).toBe(budget.stepsUsed);
});
