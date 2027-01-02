import test from 'node:test';import assert from 'node:assert/strict';import {createVegaView} from '../dist/index.js';
// Recorded with browser Vega: independent sanitizer results on the same URL.
const pixels=["data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAIAAAABCAYAAAD0In+KAAAAD0lEQVR4AWL6z8DwH4QBAAAA///agZIkAAAABklEQVQDABIJA/9FjHO7AAAAAElFTkSuQmCC", "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAIAAAABCAYAAAD0In+KAAAAD0lEQVR4AWJiYPj/H4QBAAAA//92SiVVAAAABklEQVQDAA4NA/9YSjNAAAAAAElFTkSuQmCC", "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAIAAAABCAYAAAD0In+KAAAAD0lEQVR4AWJiaGD4D8IAAAAA///qqMMJAAAABklEQVQDAAsVAwEnpO6hAAAAAElFTkSuQmCC", "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAIAAAABCAYAAAD0In+KAAAAD0lEQVR4AWL6v5ThPwgDAAAA///U7/MMAAAABklEQVQDABh7BUkJHJ7eAAAAAElFTkSuQmCC", "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAIAAAABCAYAAAD0In+KAAAAD0lEQVR4AWJqYGj4D8IAAAAA//9FsBRGAAAABklEQVQDABAVBAHv/aj4AAAAAElFTkSuQmCC", "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAIAAAABCAYAAAD0In+KAAAAD0lEQVR4AWJiYGD4D8IAAAAA//9QayJMAAAABklEQVQDAAYVAgHM1Qc9AAAAAElFTkSuQmCC"];
const bytes=n=>Uint8Array.from(Buffer.from(pixels[n].split(',')[1],'base64'));
const spec=count=>({signals:[{name:'url',value:'a.png'},{name:'rows',value:Array.from({length:count},(_,id)=>({id}))}],data:[{name:'rows',values:{signal:'rows'}}],marks:[{name:'images',type:'image',interactive:false,from:{data:'rows'},encode:{update:{url:{signal:'url'},width:{value:20},height:{value:12}}}}]});
test('callback rejection becomes an item-owned empty image without diagnostics',async()=>{let calls=0;const logs=[];const view=createVegaView(spec(1),{readFile:async()=>{calls++;throw Error('image unavailable')},onDiagnostic:m=>logs.push(m)});const svg=new TextDecoder().decode(await view.render());assert(svg.includes('xlink:href=""'));await view.render();assert.equal(calls,1);assert.deepEqual(logs,[])});
test('duplicate same URL successes load independently',async()=>{let calls=0;const view=createVegaView(spec(2),{readFile:async()=>bytes(calls++)});const svg=new TextDecoder().decode(await view.render());assert.equal(calls,2);assert(svg.includes(pixels[0]));assert(svg.includes(pixels[1]))});
test('A to B to A retries successful image while forced unchanged URL stays cached',async()=>{let calls=0;const view=createVegaView(spec(1),{readFile:async()=>bytes(calls++)});await view.render();view.signal('url','a.png',{force:true});await view.render();assert.equal(calls,1);view.signal('url','b.png');await view.render();view.signal('url','a.png');await view.render();assert.equal(calls,3)});
test('a recreated image reloads the same URL',async()=>{let calls=0;const view=createVegaView(spec(1),{readFile:async()=>bytes(calls++)});await view.render();view.signal('rows',[]);await view.render();view.signal('rows',[{id:0}]);await view.render();assert.equal(calls,2)});
test('falsy URL keeps the prior successful image slot',async()=>{const view=createVegaView(spec(1),{readFile:async()=>bytes(0)});await view.render();view.signal('url','');const svg=new TextDecoder().decode(await view.render());assert(svg.includes(pixels[0]))});
test('supplied URL string resource keeps precedence',async()=>{let calls=0;const view=createVegaView(spec(2),{runtime:{files:{'a.png':pixels[0]}},readFile:async()=>{calls++;return bytes(1)}});await view.render();assert.equal(calls,0)});
test('missing capability, official abort, result type and invalid UTF8 remain hard',async()=>{
 await assert.rejects(createVegaView(spec(1)).render(),/No file capability/);
 const controller=new AbortController(),reason=Error('official abort');await assert.rejects(createVegaView(spec(1),{signal:controller.signal,readFile:async()=>{controller.abort(reason);throw Error('callback failure')}}).render(),e=>e===reason);
 await assert.rejects(createVegaView(spec(1),{readFile:async()=>[]}).render(),/Uint8Array/);
 await assert.rejects(createVegaView(spec(1),{readFile:async()=>new Uint8Array([255])}).render(),/encoded|encoding|UTF/);
});

test('direct URI and supplied string transitions retain the current item image for falsy URLs',async()=>{
  const runtime={files:{'supplied.png':pixels[3]}};let calls=0;
  const view=createVegaView(spec(1),{runtime,readFile:async()=>bytes(calls++)});
  await view.render();
  for(const url of [pixels[4],'','supplied.png',null,false,0]){
    view.signal('url',url);const svg=new TextDecoder().decode(await view.render());
    assert(svg.includes(url===pixels[4]||url===''?pixels[4]:pixels[3]));
    assert.equal(Object.keys(runtime.files).filter(key=>key.startsWith('\0image:')).length,1);
  }
  view.signal('url','a.png');await view.render();assert.equal(calls,2);
});

test('keyed replacement and reorder retain independent image results while removal prunes receipts',async()=>{
  const source=spec(2);source.marks[0].key='id';let calls=0;const runtime={};
  const view=createVegaView(source,{runtime,readFile:async()=>bytes(calls++)});
  await view.render();view.signal('rows',[{id:1},{id:0}]);
  // Vega retains surviving keyed items in collection order when source rows reorder.
  const svg=new TextDecoder().decode(await view.render());assert.equal(calls,2);assert(svg.includes(pixels[0])&&svg.includes(pixels[1]));assert(svg.indexOf(pixels[0])<svg.indexOf(pixels[1]));
  view.signal('rows',[{id:1}]);await view.render();assert.equal(Object.keys(runtime.files).length,1);
  view.signal('rows',[{id:1},{id:0}]);await view.render();assert.equal(calls,3);assert.equal(Object.keys(runtime.files).length,2);
});

test('portable failed and falsy image seeds are consumed once at fresh scene paths',async()=>{
  for(const failure of [false,true]){
    const source=spec(1);source.signals[0].value='';const runtime={files:{['\0image:'+JSON.stringify({path:[0,0],url:'a.png'})]:failure?{error:'saved failure'}:pixels[0]}};let calls=0;
    const view=createVegaView(source,{runtime,readFile:async()=>{calls++;return bytes(1)}});
    const svg=new TextDecoder().decode(await view.render());assert(svg.includes(failure?'xlink:href=""':pixels[0]));
    assert.equal(calls,0);assert(Object.keys(runtime.files).every(key=>JSON.parse(key.slice(7)).item!==undefined));
    view.signal('rows',[]);await view.render();assert.equal(Object.keys(runtime.files).length,0);
    view.signal('rows',[{id:0}]).signal('url','a.png');await view.render();assert.equal(calls,1);
  }
});

test('native direct receipts reconcile before accepted output-failure recovery and preserve host edits',async()=>{
  const source=spec(1);source.signals[0].value=pixels[4];source.signals.push({name:'object',value:{x:1}});
  const runtime={},limits={maxOutputBytes:1};const view=createVegaView(source,{runtime,limits});
  await assert.rejects(view.render(),/output byte limit/);assert.equal(runtime.inputAccepted,true);
  limits.maxOutputBytes=100000;view.signal('url','');
  const svg=new TextDecoder().decode(await view.render());assert(svg.includes(pixels[4]));assert.equal(Object.keys(runtime.files).length,1);
  const object=view.signal('object');object.x=7;object.self=object;await view.render();assert.equal(view.signal('object'),object);assert.equal(object.self,object);assert.equal(object.x,7);
});

test('image awaits preserve host aliases and official failures never become receipts',async()=>{
  const source=spec(1);source.signals.push({name:'object',value:{x:1}});let release,started;
  const waiting=new Promise(resolve=>{started=resolve});const view=createVegaView(source,{readFile:()=>{started();return new Promise(resolve=>{release=resolve})}});
  const rendering=view.render();await waiting;const object=view.signal('object');object.x=9;object.self=object;release(bytes(0));await rendering;
  assert.equal(view.signal('object'),object);assert.equal(object.self,object);assert.equal(object.x,9);
  let stop=false;const reason=Error('official budget'),runtime={};const budgetView=createVegaView(spec(1),{runtime,checkBudget:()=>{if(stop)throw reason},readFile:async()=>{stop=true;throw Error('callback')}});
  await assert.rejects(budgetView.render(),e=>e===reason);assert.equal(Object.keys(runtime.files).length,0);
  const corrupt=spec(1);delete corrupt.marks[0].encode.update.width;delete corrupt.marks[0].encode.update.height;
  await assert.rejects(createVegaView(corrupt,{readFile:async()=>new Uint8Array([137,80,78,71])}).render(),/image|PNG|png|truncated|signature/i);
});

test('large native data URI receipts account for both resource key and value and recover under raised limits',async()=>{
  const source=spec(1),uri=pixels[0]+'\n'.repeat(4096);source.signals[0].value=uri;
  const limits={maxInputBytes:JSON.stringify(source).length+2000,maxOutputBytes:200000},runtime={};
  const view=createVegaView(source,{runtime,limits});await assert.rejects(view.render(),/input byte limit/);
  assert.equal(runtime.inputAccepted,true);limits.maxInputBytes=200000;view.signal('url','');
  const svg=new TextDecoder().decode(await view.render());assert(svg.includes(pixels[0]));assert.equal(Object.keys(runtime.files).length,1);
});
