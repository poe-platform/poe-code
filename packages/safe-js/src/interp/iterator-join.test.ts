import {expect, it} from "vitest";
import {Budget, declareHostOperation, dump, run} from "../index.js";

it.each([
  {expression: '[].values().join()', expected: ''},
  {expression: '[1,2,3].values().join()', expected: '1,2,3'},
  {expression: '[1,null,undefined,4n].values().join("-")', expected: '1---4'},
  {expression: '[1,2].values().join(null)', expected: '1null2'},
  {expression: '[1,2].values().join("")', expected: '12'},
  {expression: '[[1,2],{toString(){return "x"}}].values().join("|")', expected: '1,2|x'},
  {expression: '[].values().join({toString(){throw 7}})', expected: 7, throws: true}
])('joins iterator values: $expression', async ({expression, expected, throws}) => {
  expect(await run(throws ? `try{return ${expression}}catch(e){return e}` : `return ${expression}`))
    .toMatchObject({ok:true, returnValue:expected});
});

it.each(['separator', 'value', 'next', 'done', 'read'])('preserves order and closing on %s failures', async stage => {
  const source = `const log=[];const reason={};const bad={toString(){log.push("convert");throw reason}};
    const it={get next(){log.push("next-method");return function(){log.push("next");${stage === 'next' ? 'throw reason;' : ''}
      return {get done(){log.push("done");${stage === 'done' ? 'throw reason;' : 'return false;'}},
        get value(){log.push("value");${stage === 'read' ? 'throw reason;' : 'return bad;'}}}}},
      return(){log.push("close");throw 99}};
    try{Iterator.prototype.join.call(it,${stage === 'separator' ? 'bad' : '"|"'})}catch(e){return [e===reason,log]}`;
  const expected = stage === 'separator' ? ['convert','close'] : stage === 'next' ? ['next-method','next']
    : stage === 'done' ? ['next-method','next','done'] : ['next-method','next','done','value',...(stage === 'value' ? ['convert','close'] : [])];
  expect(await run(source)).toMatchObject({ok:true,returnValue:[true,expected]});
});

it('bounds joined output without executing guest cleanup after a fatal budget failure', async () => {
  let closed = 0;
  await expect(run('const it={next(){return {value:"abcdef"}},return(){closed();return {}}};return Iterator.prototype.join.call(it,"-")',
    {budget:new Budget({stringLength:10}),bindings:{closed:()=>{closed++}}})).rejects.toMatchObject({code:'budgetExceeded',budget:'stringLength'});
  expect(closed).toBe(0);
});

it.each(['separator-exotic-get','separator-exotic-call','separator-string-get','separator-string-call','separator-value-call',
  'value-exotic-get','value-exotic-call','value-string-get','value-string-call','value-value-call'])
('restores %s without rereading changed conversion hooks', async stage => {
  const separator = stage.startsWith('separator');
  const hook = stage.includes('exotic') ? '[Symbol.toPrimitive]' : stage.includes('string') ? 'toString' : 'valueOf';
  const key = stage.includes('exotic') ? 'Symbol.toPrimitive' : stage.includes('string') ? '"toString"' : '"valueOf"';
  const getter = stage.endsWith('get');
  const converted = separator ? '"|"' : '"x"';
  const source = `const log=[];const converted={${stage.includes('value-call') ? 'toString(){log.push("fallback");return {}},' : ''}
    ${getter ? 'get ' : ''}${hook}(){log.push("hook");Object.defineProperty(this,${key},{value:()=>{throw 99}});mark();
      return ${getter ? `()=>${converted}` : converted}}};
    return [[${separator ? '1,2' : 'converted,converted'}].values().join(${separator ? 'converted' : '"|"'}),log];`;
  // A second conversion of the deliberately changed object must see the replacement.
  const executable = separator ? source : source.replace('converted,converted','converted,2');
  const expected = [separator ? '1|2' : 'x|2',stage.includes('value-call') ? ['fallback','hook'] : ['hook']];
  const entered=Promise.withResolvers<void>();
  const original=run(executable,{bindings:{mark:declareHostOperation(()=>entered.resolve(),'re-issue')}});
  await Promise.race([entered.promise,original.then(()=>{throw new Error('Finished before checkpoint')})]);
  let snapshot;
  try{await original.pause();snapshot=JSON.parse(await dump(original));}
  finally{original.resume();expect(await original).toMatchObject({ok:true,returnValue:expected});}
  for(let cycle=0;cycle<2;cycle++)expect(await run(executable,{snapshot,bindings:{mark:declareHostOperation(()=>{throw new Error('Repeated conversion')},'re-issue')}}))
    .toMatchObject({ok:true,returnValue:expected});
});

it('continues successive conversion stages and fallback calls without repeating prefixes', async () => {
  const source = `const log=[];const separator={get [Symbol.toPrimitive](){log.push("separator-get");mark(1);
      return function(){log.push("separator-call");mark(2);return "|"}}};
    const value={toString(){log.push("string");mark(3);return {}},valueOf(){log.push("value");mark(4);return 7}};
    return [[value,8].values().join(separator),log];`;
  const expected=['7|8',['separator-get','separator-call','string','value']];
  let snapshot;
  for(let step=1;step<=4;step++){
    const entered=Promise.withResolvers<void>();
    const execution=run(source,{snapshot,bindings:{mark:declareHostOperation((current:number)=>{
      if(current<step)throw new Error('Repeated conversion prefix');
      if(current===step)entered.resolve();
    },'re-issue')}});
    await Promise.race([entered.promise,execution.then(()=>{throw new Error('Finished before checkpoint')})]);
    try{await execution.pause();snapshot=JSON.parse(await dump(execution));}
    finally{execution.resume();expect(await execution).toMatchObject({ok:true,returnValue:expected});}
  }
  expect(await run(source,{snapshot,bindings:{mark:declareHostOperation(()=>{throw new Error('Repeated conversion')},'re-issue')}}))
    .toMatchObject({ok:true,returnValue:expected});
});

it.each(['separator','value'])('restores a deleted conversion Proxy trap for the %s',async location=>{
  const source=`const log=[];const converted=new Proxy({[Symbol.toPrimitive](){return "x"}},
    {get(target,key){log.push(String(key));delete this.get;mark();return Reflect.get(target,key)}});
    return [[${location==='separator'?'1,2':'converted,2'}].values().join(${location==='separator'?'converted':'"|"'}),log];`;
  const expected=[location==='separator'?'1x2':'x|2',['Symbol(Symbol.toPrimitive)']];
  const entered=Promise.withResolvers<void>();
  const original=run(source,{bindings:{mark:declareHostOperation(()=>entered.resolve(),'re-issue')}});
  await Promise.race([entered.promise,original.then(()=>{throw new Error('Finished before checkpoint')})]);
  let snapshot;
  try{await original.pause();snapshot=JSON.parse(await dump(original));}
  finally{original.resume();expect(await original).toMatchObject({ok:true,returnValue:expected});}
  expect(await run(source,{snapshot,bindings:{mark:declareHostOperation(()=>{throw new Error('Repeated conversion')},'re-issue')}}))
    .toMatchObject({ok:true,returnValue:expected});
});

it('retains the conversion error when return itself checkpoints and throws',async()=>{
  const source=`const reason={};const value={toString(){throw reason}};
    const it={next(){return {value}},return(){mark();throw 99}};
    try{Iterator.prototype.join.call(it)}catch(e){return e===reason}`;
  const entered=Promise.withResolvers<void>();
  const original=run(source,{bindings:{mark:declareHostOperation(()=>entered.resolve(),'re-issue')}});
  await Promise.race([entered.promise,original.then(()=>{throw new Error('Finished before checkpoint')})]);
  let snapshot;
  try{await original.pause();snapshot=JSON.parse(await dump(original));}
  finally{original.resume();expect(await original).toMatchObject({ok:true,returnValue:true});}
  expect(await run(source,{snapshot,bindings:{mark:declareHostOperation(()=>{throw new Error('Repeated close')},'re-issue')}}))
    .toMatchObject({ok:true,returnValue:true});
});

it.each(['exotic','ordinary'].flatMap(kind=>[true,false].map(separator=>({kind,separator}))))
('continues a deleted $kind conversion getter (separator=$separator)',async({kind,separator})=>{
  const key=kind==='exotic'?'Symbol.toPrimitive':'"toString"';
  const hook=kind==='exotic'?'[Symbol.toPrimitive]':'toString';
  const source=`const hints=[];const converted={get ${hook}(){delete this[${key}];Object.setPrototypeOf(this,null);mark();
    return function(hint){hints.push(hint);return "x"}}};return [[${separator?'1,2':'converted,2'}].values().join(${separator?'converted':'"|"'}),hints]`;
  const expected=[separator?'1x2':'x|2',[kind==='exotic'?'string':undefined]];
  const entered=Promise.withResolvers<void>();
  const original=run(source,{bindings:{mark:declareHostOperation(()=>entered.resolve(),'re-issue')}});
  await Promise.race([entered.promise,original.then(()=>{throw new Error('Finished before checkpoint')})]);
  let snapshot;
  try{await original.pause();snapshot=JSON.parse(await dump(original));}
  finally{original.resume();expect(await original).toMatchObject({ok:true,returnValue:expected});}
  expect(await run(source,{snapshot,bindings:{mark:declareHostOperation(()=>{throw new Error('Repeated deleted getter')},'re-issue')}}))
    .toMatchObject({ok:true,returnValue:expected});
});
