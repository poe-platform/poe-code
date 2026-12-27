import {expect,it} from "vitest";
import {declareHostOperation,dump,run,type RunSnapshot} from "./index.js";

it.each([
 {name:'non-global matching survives recompile',source:`const r=/a/;r.lastIndex={valueOf(){r.compile('a','g');mark(1);return 0}};const x=r[Symbol.match]('aba');return [Array.from(x),x.index,r.lastIndex]`,expected:[['a'],0,1],steps:1},
 {name:'result array prototype',source:`let n=0;const r={flags:'g',exec(){mark(++n);return n===1?{0:'a'}:null}};const x=RegExp.prototype[Symbol.match].call(r,'a');return [Object.getPrototypeOf(x)===Array.prototype,x[0]]`,expected:[true,'a'],steps:2},

 {name:'proxy result and receiver',source:`let n=0,called=false;const r=new Proxy({flags:'g',lastIndex:0,exec(){return called++?null:new Proxy({0:'a'},{get(t,k){mark(++n);return t[k]}})}},{get(t,k){mark(++n);return t[k]},set(t,k,v){mark(++n);t[k]=v;return true}});return RegExp.prototype[Symbol.match].call(r,'a')`,expected:['a'],steps:5},
 {name:'bound match',source:`const r={flags:'',exec(){mark(1);return {0:'a'}}};return RegExp.prototype[Symbol.match].bind(r)('a')[0]`,expected:'a',steps:1},
 {name:'nested match',source:`const r={flags:'',exec(){const inner=/b/[Symbol.match]({toString(){mark(1);return 'b'}});mark(2);return inner}};return RegExp.prototype[Symbol.match].call(r,'a')[0]`,expected:'b',steps:2},
 {name:'invalid exec result',source:`const r={flags:'g',exec(){mark(1);return 1}};try{RegExp.prototype[Symbol.match].call(r,'a')}catch(e){return e instanceof TypeError}`,expected:true,steps:1},
 {name:'throwing match getter',source:`const thrown={};const r={flags:'g',exec(){return {get 0(){mark(1);throw thrown}}}};try{RegExp.prototype[Symbol.match].call(r,'a')}catch(e){return e===thrown}`,expected:true,steps:1},
 {name:'advance setter failure',source:`let n=0;const r={flags:'g',get lastIndex(){return 0},set lastIndex(v){if(v){mark(1);throw undefined}},exec(){n++;return {0:''}}};try{RegExp.prototype[Symbol.match].call(r,'a')}catch(e){return [e===undefined,n]}`,expected:[true,1],steps:1},
 {name:'captured flags after mutation',source:`let n=0;const r={get flags(){Object.defineProperty(this,'flags',{value:''});mark(1);return 'gv'},lastIndex:0,exec(){return n++?null:{get 0(){mark(2);return ''}}}};return [RegExp.prototype[Symbol.match].call(r,'😀'),r.lastIndex]`,expected:[[''],2],steps:2},
 {name:'completed matches survive result mutation',source:`let n=0;const result={0:'a'};const r={flags:'g',exec(){if(n++===0)return result;result[0]='b';mark(1);return null}};return RegExp.prototype[Symbol.match].call(r,'a')`,expected:['a'],steps:1},

 {name:'input conversion',source:`return Array.from(/a/g[Symbol.match]({toString(){mark(1);return 'aba'}}))`,expected:['a','a'],steps:1},
 {name:'non-global cursor',source:`const r=/a/;r.lastIndex={valueOf(){mark(1);return 0}};return Array.from(r[Symbol.match]('aba'))`,expected:['a'],steps:1},
 {name:'custom exec calls',source:`let n=0;const r=/a/g;r.exec=function(v){mark(++n);return RegExp.prototype.exec.call(this,v)};return r[Symbol.match]('aba')`,expected:['a','a'],steps:3},
 {name:'String.match uses saved RegExp frame',source:`let n=0;const r=/a/g;r.exec=function(v){mark(++n);return RegExp.prototype.exec.call(this,v)};return 'aba'.match(r)`,expected:['a','a'],steps:3},
 {name:'flags getter and conversion',source:`const r={get flags(){mark(1);return {toString(){mark(2);return 'g'}}},set lastIndex(v){mark(3)},exec(){mark(4);return null}};return RegExp.prototype[Symbol.match].call(r,'a')`,expected:null,steps:4},
 {name:'match text getter and conversion',source:`let n=0;const r={flags:'g',exec(){return n++?null:{get 0(){mark(1);return {toString(){mark(2);return 'A'}}}}}};return RegExp.prototype[Symbol.match].call(r,'a')`,expected:['A'],steps:2},
 {name:'empty match cursor',source:`let n=0,cursor=0;const r={flags:'gu',get lastIndex(){mark(1);return {valueOf(){mark(2);return cursor}}},set lastIndex(v){cursor=v;if(v!==0)mark(3)},exec(){return n++?null:{0:''}}};return [RegExp.prototype[Symbol.match].call(r,'😀'),cursor]`,expected:[[''],2],steps:3},
 {name:'non-global result identity',source:`const result={};const r={flags:'',exec(){mark(1);return result}};return RegExp.prototype[Symbol.match].call(r,'a')===result`,expected:true,steps:1},
 {name:'changing exec getter',source:`const r={flags:'',get exec(){Object.defineProperty(this,'exec',{get(){throw 'reread'}});mark(1);return function(){mark(2);return null}}};return RegExp.prototype[Symbol.match].call(r,'a')`,expected:null,steps:2},
 {name:'abrupt exec',source:`const r={flags:'g',exec(){mark(1);throw undefined}};try{RegExp.prototype[Symbol.match].call(r,'a')}catch(e){return e===undefined}`,expected:true,steps:1},
])("retains RegExp matching progress: $name", async ({name, source, expected, steps}) => {
  let snapshot: RunSnapshot | undefined;
  for (let step = 1; step <= steps; step++) {
    const entered = Promise.withResolvers<void>();
    const execution = run(source, {snapshot, bindings: {mark: declareHostOperation((index: number) => {
      if (index < step) throw new Error("Repeated RegExp matching prefix");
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
      if (index <= step) throw new Error("Repeated RegExp matching prefix");
    }}})).toMatchObject({ok: true, returnValue: expected});
  }
});
