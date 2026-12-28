import {expect,it} from 'vitest';
import {Budget,dump,run,type RunSnapshot} from '../../index.js';

const bases=[[2,'0b'],[8,'0o'],[16,'0x']] as const;
it.each(bases.flatMap(([radix,prefix])=>['format','formatToParts','formatRange','formatRangeToParts'].map(method=>({radix,prefix,method}))))('clamps base-$radix string overflow in $method',async({radix,prefix,method})=>{
 const input=prefix+(1n<<1024n).toString(radix),range=method.includes('Range');
 const source=`const f=new Intl.NumberFormat('en');const result=f.${method}(${range?'0,':''}${JSON.stringify(input)});return typeof result==='string'?result:result.map(p=>p.value).join('')`;
 expect(await run(source)).toMatchObject({ok:true,returnValue:range?'0–∞':'∞'});
});

it.each(bases)('retains exact finite base-%s string values in portable formatting',async(radix,prefix)=>{
 const input=prefix+9007199254740993n.toString(radix);
 expect(await run(`return new Intl.NumberFormat('en',{style:'unit',unit:'meter'}).format(${JSON.stringify(input)})`))
  .toMatchObject({ok:true,returnValue:'9,007,199,254,740,993 m'});
});

it('keeps huge BigInts finite',async()=>{
 expect(await run(`return new Intl.NumberFormat('en',{notation:'scientific'}).format(1n<<2048n)`))
  .toMatchObject({ok:true,returnValue:'3.232E616'});
});

it.each(['0x','0xg','-0x1','+0b1','0o8'])('preserves invalid numeric syntax %s',async input=>{
 expect(await run(`return new Intl.NumberFormat('en').format(${JSON.stringify(input)})`)).toMatchObject({ok:true,returnValue:'NaN'});
});

it('preserves whitespace and uppercase prefix handling through restore',async()=>{
 const input=' \t0X'+(1n<<1024n).toString(16)+'\n';
 const source=`const f=new Intl.NumberFormat('en');const input=${JSON.stringify(input)};await 0;return f.format(input)`,initial=run(source);
 const snapshot=JSON.parse(await dump(initial));
 expect(await initial).toMatchObject({ok:true,returnValue:'∞'});
 for(let cycle=0;cycle<2;cycle++)expect(await run(source,{snapshot})).toMatchObject({ok:true,returnValue:'∞'});
});

it('retains overflowing string conversion across work-budget checkpoints',async()=>{
 const input='0x'+(1n<<1024n).toString(16);
 const source=`const f=new Intl.NumberFormat('en');let calls=0;const input={valueOf(){calls++;return ${JSON.stringify(input)}}};await 0;return [f.format(input),calls]`,initial=run(source),expected={ok:true,returnValue:['∞',1]};
 let snapshot:RunSnapshot=JSON.parse(await dump(initial)),result;
 expect(await initial).toMatchObject(expected);
 for(let slice=0;slice<30;slice++){
  const task=run(source,{snapshot,budget:new Budget({maxSteps:32})});
  try{result=await task;break}catch(error){expect(error).toMatchObject({budget:'steps'})}
  snapshot=JSON.parse(await dump(task,{onFailure:'checkpoint'}));expect(snapshot.execution).toBeDefined();
 }
 expect(result).toMatchObject(expected);
});
