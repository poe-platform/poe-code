import {expect,it,vi} from "vitest";
import {Budget,type CompileOwner} from "../interp/budget.js";
import {parseExecutableModule,parseSourceModule,type DynamicCompilationProgress} from "./parser.js";
import {Lexer} from "./tokenizer.js";

it.each(["executable","module","compact module"])("retains initial %s compiler work across one-step slices",kind=>{
  const source=kind==="executable"?"return /a/gi.source;":"import {x} from 'm';export const re=/a/gi;await x;";
  const compile=(owner?:CompileOwner,progress?:DynamicCompilationProgress)=>kind==="executable"
    ? parseExecutableModule(source,"input.js",owner,undefined,progress)
    : parseSourceModule(source,"input.js",owner,{compactAst:kind==="compact module",progress});
  const scans=vi.spyOn(Lexer.prototype,"readRegexToken");
  try{
    const baseline=new Budget(),lease=baseline.acquireCompileOwner(false);
    let expected;
    try{expected=compile(lease.owner)}finally{lease.release()}
    const scanCount=scans.mock.calls.length;scans.mockClear();
    const progress:DynamicCompilationProgress={index:0};
    let result,total=0;
    for(let slice=0;slice<baseline.stepsUsed+2;slice++){
      const budget=new Budget({maxSteps:1}),lease=budget.acquireCompileOwner(false);
      try{result=compile(lease.owner,progress)}catch(error){expect(error).toMatchObject({budget:"steps"})}
      finally{total+=Math.min(budget.stepsUsed,1);lease.release()}
      if(result!==undefined)break;
    }
    expect(result).toEqual(expected);
    expect(total).toBe(baseline.stepsUsed);
    expect(scans).toHaveBeenCalledTimes(scanCount);
  }finally{scans.mockRestore()}
});

it.each([
  {source:"/abc/gi",steps:[80,100],peak:[56,56]},
  {source:"`x${/a/u}${`y${/b/g}`}`",steps:[96,173],peak:[39,39]},
  {source:"/a/; /b/; function f(){return /c/}",steps:[123,179],peak:[39,39]}
])("preserves recorded initial compilation costs for $source",({source,steps,peak})=>{
  for(const [index,kind] of ["executable","module"].entries()){
    const budget=new Budget(),operation=budget.acquireCompileOwner(false);
    try{if(kind==="executable")parseExecutableModule(source,"input.js",operation.owner);
      else parseSourceModule(source,"input.js",operation.owner);}
    finally{operation.release()}
    expect(budget.stepsUsed).toBe(steps[index]);
    expect(budget.peakDataSize).toBe(peak[index]);
    expect(budget.currentDataSize).toBe(0);
  }
});

it.each(["executable","module"])("binds pending %s compilation to its source",kind=>{
  const source="/abc/gi",progress:DynamicCompilationProgress={index:0};
  const compile=(text:string,owner?:CompileOwner)=>kind==="executable"
    ? parseExecutableModule(text,"input.js",owner,undefined,progress)
    : parseSourceModule(text,"input.js",owner,{progress});
  const budget=new Budget({maxSteps:source.length+1}),operation=budget.acquireCompileOwner(false);
  try{expect(()=>compile(source,operation.owner)).toThrow()}finally{operation.release()}
  expect(()=>compile("/xyz/gi")).toThrow("Pending compilation does not match its source and context");
});

it.each([0, 1])("binds a module to its source before source charging completes (%i steps)", maxSteps => {
  const progress: DynamicCompilationProgress = {index: 0};
  const budget = new Budget({maxSteps}), operation = budget.acquireCompileOwner(false);
  try {expect(() => parseSourceModule("export const a = 1", "input.js", operation.owner, {progress})).toThrow();}
  finally {operation.release();}
  expect(() => parseSourceModule("export const b = 2", "input.js", undefined, {progress}))
    .toThrow("Pending compilation does not match its source and context");
});
