import {expect,it} from "vitest";
import {declareHostOperation,dump,run,type RunSnapshot} from "./index.js";

it.each([
 {name:'proxy pattern property reads',source:`let n=0;const p=new Proxy({[Symbol.match]:true,source:'a',flags:'g'},{get(t,k,r){mark(++n);return Reflect.get(t,k,r)}});const x=new RegExp(p);return [x.source,x.flags]`,expected:['a','g'],steps:3},
 {name:'mutating regex detection getter',source:`const p={get [Symbol.match](){Object.defineProperty(this,Symbol.match,{get(){throw 'reread'}});mark(1);return false},toString(){mark(2);return 'a'}};return new RegExp(p).source`,expected:'a',steps:2},

 {name:'bound constructor',source:`const C=RegExp.bind(null);return new C({toString(){mark(1);return 'a'}}).source`,expected:'a',steps:1},
 {name:'subclass constructor',source:`class C extends RegExp{};const r=new C({toString(){mark(1);return 'a'}});return [r.source,r instanceof C]`,expected:['a',true],steps:1},
 {name:'nested construction',source:`const p={toString(){const r=new RegExp({toString(){mark(1);return 'a'}});mark(2);return r.source}};return new RegExp(p).source`,expected:'a',steps:2},
 {name:'captured source before flags mutate it',source:`const p={[Symbol.match]:true,source:'a',get flags(){this.source='b';mark(1);return 'g'}};const r=new RegExp(p);return [r.source,r.flags]`,expected:['a','g'],steps:1},
 {name:'captured regex slots before prototype callback',source:`const p=/a/g;const C=new Proxy(function(){},{get(t,k,r){if(k==='prototype'){p.compile('b','i');mark(1);return RegExp.prototype}return Reflect.get(t,k,r)}});const x=Reflect.construct(RegExp,[p],C);return [x.source,x.flags]`,expected:['a','g'],steps:1},
 {name:'null prototype fallback',source:`const C=new Proxy(function(){},{get(t,k,r){if(k==='prototype'){mark(1);return null}return Reflect.get(t,k,r)}});const x=Reflect.construct(RegExp,['a'],C);return [x.source,Object.getPrototypeOf(x)===RegExp.prototype]`,expected:['a',true],steps:1},
 {name:'invalid flags after source conversion',source:`try{new RegExp({toString(){mark(1);return 'a'}},{toString(){mark(2);return 'gg'}})}catch(e){return e instanceof SyntaxError}`,expected:true,steps:2},
 {name:'explicit flags skip pattern flags getter',source:`const p={[Symbol.match]:true,get source(){mark(1);return 'a'},get flags(){throw 'unexpected'}};return new RegExp(p,'i').flags`,expected:'i',steps:1},

 {name:'pattern conversion',source:`return new RegExp({toString(){mark(1);return 'a'}}).source`,expected:'a',steps:1},
 {name:'flag conversion',source:`return new RegExp('a',{toString(){mark(1);return 'g'}}).flags`,expected:'g',steps:1},
 {name:'regex detection getter',source:`const p={get [Symbol.match](){mark(1);return true},source:'a',flags:'g'};const r=new RegExp(p);return [r.source,r.flags]`,expected:['a','g'],steps:1},
 {name:'source and flags getters',source:`const p={[Symbol.match]:true,get source(){mark(1);return 'a'},get flags(){mark(2);return 'g'}};const r=new RegExp(p);return [r.source,r.flags]`,expected:['a','g'],steps:2},
 {name:'successive conversions',source:`const p={[Symbol.match]:true,source:{toString(){mark(1);return 'a'}},flags:{toString(){mark(2);return 'g'}}};const r=new RegExp(p);return [r.source,r.flags]`,expected:['a','g'],steps:2},
 {name:'call shortcut constructor getter',source:`const r=/a/;Object.defineProperty(r,'constructor',{get(){mark(1);return RegExp}});return RegExp(r)===r`,expected:true,steps:1},
 {name:'call without construction',source:`return RegExp({toString(){mark(1);return 'b'}}).source`,expected:'b',steps:1},
 {name:'newTarget prototype getter',source:`const proto={};const Target=new Proxy(function(){},{get(t,k,r){if(k==='prototype'){mark(1);return proto}return Reflect.get(t,k,r)}});const x=Reflect.construct(RegExp,['a'],Target);return Object.getPrototypeOf(x)===proto`,expected:true,steps:1},
 {name:'throwing source conversion',source:`const thrown={};try{new RegExp({toString(){mark(1);throw thrown}})}catch(e){return e===thrown}`,expected:true,steps:1},
 {name:'default species invokes pattern match getter',source:`const r=/a/g;Object.defineProperty(r,Symbol.match,{get(){mark(1);return true}});return r[Symbol.matchAll]('aba').next().value.index`,expected:0,steps:1},
])("retains RegExp construction progress: $name", async ({name, source, expected, steps}) => {
  let snapshot: RunSnapshot | undefined;
  for (let step = 1; step <= steps; step++) {
    const entered = Promise.withResolvers<void>();
    const execution = run(source, {snapshot, bindings: {mark: declareHostOperation((index: number) => {
      if (index < step) throw new Error("Repeated RegExp construction prefix");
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
      if (index <= step) throw new Error("Repeated RegExp construction prefix");
    }}})).toMatchObject({ok: true, returnValue: expected});
  }
});
