import {expect,it} from "vitest";
import {declareHostOperation,dump,run,type RunSnapshot} from "./index.js";

it.each([
 {name:'mutating conversion hook getter',source:`const r=/z/;const p={get [Symbol.toPrimitive](){Object.defineProperty(this,Symbol.toPrimitive,{value:()=>{throw 'reread'}});mark(1);return function(){mark(2);return 'a'}}};r.compile(p);return r.source`,expected:'a',steps:2},
 {name:'flags throw after changing receiver',source:`const r=/z/;const thrown={};try{r.compile('a',{toString(){r.compile('b');mark(1);throw thrown}})}catch(e){return [e===thrown,r.source]}`,expected:[true,'b'],steps:1},
 {name:'invalid compiled pattern',source:`const r=/z/;try{r.compile({toString(){mark(1);return '['}})}catch(e){return [e instanceof SyntaxError,r.source]}`,expected:[true,'z'],steps:1},
 {name:'read-only cursor changes pattern before throwing',source:`const r=/z/;Object.defineProperty(r,'lastIndex',{writable:false});try{r.compile({toString(){mark(1);return 'a'}})}catch(e){return [e instanceof TypeError,r.source]}`,expected:[true,'a'],steps:1},

 {name:'pattern conversion',source:`const r=/z/;r.compile({toString(){mark(1);return 'a'}});return [r.source,r.flags,r.lastIndex]`,expected:['a','',0],steps:1},
 {name:'flag conversion',source:`const r=/z/;r.compile('a',{toString(){mark(1);return 'g'}});return r.flags`,expected:'g',steps:1},
 {name:'successive conversions',source:`const r=/z/;r.compile({toString(){mark(1);return 'a'}},{toString(){mark(2);return 'g'}});return [r.source,r.flags]`,expected:['a','g'],steps:2},
 {name:'conversion hook getter and call',source:`const r=/z/;r.compile({get [Symbol.toPrimitive](){mark(1);return function(){mark(2);return 'a'}}});return r.source`,expected:'a',steps:2},
 {name:'bound compile',source:`const r=/z/;r.compile.bind(r)({toString(){mark(1);return 'a'}});return r.source`,expected:'a',steps:1},
 {name:'throwing source conversion',source:`const thrown={};const r=/z/;try{r.compile({toString(){mark(1);throw thrown}})}catch(e){return [e===thrown,r.source]}`,expected:[true,'z'],steps:1},
 {name:'flag conversion mutates receiver',source:`const r=/z/;r.compile('a',{toString(){r.compile('b');mark(1);return 'g'}});return [r.source,r.flags]`,expected:['a','g'],steps:1},
 {name:'nested compile',source:`const r=/z/;r.compile({toString(){const x=/x/;x.compile({toString(){mark(1);return 'a'}});mark(2);return x.source}});return r.source`,expected:'a',steps:2},
])("retains RegExp compilation progress: $name", async ({name, source, expected, steps}) => {
  let snapshot: RunSnapshot | undefined;
  for (let step = 1; step <= steps; step++) {
    const entered = Promise.withResolvers<void>();
    const execution = run(source, {snapshot, bindings: {mark: declareHostOperation((index: number) => {
      if (index < step) throw new Error("Repeated RegExp compilation prefix");
      if (index === step) entered.resolve();
    }, "re-issue")}});
    await Promise.race([entered.promise, execution.then(result => {
      throw new Error(`Finished before checkpoint: ${JSON.stringify(result)}`);
    })]);
    try {
      await execution.pause();
      snapshot = JSON.parse(await dump(execution).catch(error => {
        throw new Error(`Cannot checkpoint ${name} at step ${step}`, {cause: error});
      }));
    } finally {
      execution.resume();
      expect(await execution).toMatchObject({ok: true, returnValue: expected});
    }
    expect(await run(source, {snapshot, bindings: {mark: (index: number) => {
      if (index <= step) throw new Error("Repeated RegExp compilation prefix");
    }}})).toMatchObject({ok: true, returnValue: expected});
  }
});
