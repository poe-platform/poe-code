import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs/core";
import { CommandRegistry, DurableExecution } from "./index.js";

test("nested function scopes and positional arguments survive every boundary", async () => {
  const fs = createMemoryFuseFileSystem();
  const source = `x=global;
    inner() { record inner "$x" "$#" "$@"; x=changed; local hidden=inside; return 7; record skipped; };
    outer() { local x=outer; inner "a b" "" c; record outer "$x" "$hidden" "$1" "$?"; };
    outer original; record end "$x" "$#" "$@"`;
  try {
    for (const restore of [false, true]) {
      const calls: string[][] = [];
      const commands = new CommandRegistry([{ name: "record", execute: context => { calls.push([...context.args]); return { exitCode: 0 }; } }]);
      let execution = new DurableExecution(source, { commands, fs });
      const entered: (string | number[])[] = [];
      const left: (string | number[])[] = [];
      for (let count = 0; count < 180; count++) {
        const event = await execution.step();
        if (event.kind === "function-enter") entered.push(event.name);
        if (event.kind === "function-leave") left.push(event.name);
        if (restore) execution = DurableExecution.restore(source, execution.snapshot(), { invocations: execution.invocations, commands, fs, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
        if (event.kind === "finished") break;
      }
      assert.equal(execution.executionState, "finished");
      assert.deepEqual(entered, ["outer", "inner"]);
      assert.deepEqual(left, ["inner", "outer"]);
      assert.deepEqual(calls, [["inner", "outer", "3", "a b", "", "c"], ["outer", "changed", "", "original", "7"], ["end", "global", "0"]]);
      assert.equal(execution.result.stderr.length, 0);
    }
  } finally { await fs.destroy(); }
});

test("active calls retain their original body when a function is redefined", async () => {
  const fs = createMemoryFuseFileSystem();
  const calls: string[] = [];
  const commands = new CommandRegistry([{ name: "record", execute: context => { calls.push(context.args.join(" ")); return { exitCode: 0 }; } }]);
  const source = 'function f() { f() { record new "$1"; }; record old "$1"; f nested; record tail "$1"; }; f first; f second';
  let execution = new DurableExecution(source, { commands, fs });
  try {
    for (let count = 0; count < 120; count++) {
      const event = await execution.step();
      execution = DurableExecution.restore(source, execution.snapshot(), { invocations: execution.invocations, commands, fs, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
      if (event.kind === "finished") break;
    }
    assert.equal(execution.executionState, "finished");
    assert.deepEqual(calls, ["old first", "new nested", "tail first", "new second"]);
  } finally { await fs.destroy(); }
});

test("function prefix assignments and local declarations restore prior values and exports", async () => {
  const fs = createMemoryFuseFileSystem();
  const calls: { args: readonly string[]; env: Readonly<Record<string, string>> }[] = [];
  const commands = new CommandRegistry([{ name: "record", execute: context => { calls.push({args: [...context.args], env: {...context.env}}); return { exitCode: 0 }; } }]);
  const source = `f() { local x; record "$x"; local x=inner y="a b"; local z=$y; record "$x" "$z"; local x; record "$x"; return; };
    x=temp f; record "$x" "$y" "$z"`;
  let execution = new DurableExecution(source, { commands, fs, env: { x: "global" } });
  try {
    for (let count = 0; count < 120; count++) {
      const event = await execution.step();
      execution = DurableExecution.restore(source, execution.snapshot(), { invocations: execution.invocations, commands, fs, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
      if (event.kind === "finished") break;
    }
    assert.equal(execution.executionState, "finished");
    assert.deepEqual(calls, [
      { args: ["temp"], env: {x:"temp"} },
      { args: ["inner", "a b"], env: {x:"inner"} },
      { args: ["inner"], env: {x:"inner"} },
      { args: ["global", "", ""], env: {x:"global"} },
    ]);
  } finally { await fs.destroy(); }
});

test("quoted argument vectors preserve empty arguments, concatenation, and multi-digit positions", async () => {
  const fs = createMemoryFuseFileSystem();
  const calls: string[][] = [];
  const commands = new CommandRegistry([{ name: "record", execute: context => { calls.push([...context.args]); return { exitCode: 0 }; } }]);
  const source = `f() { record "$@"; record pre"$@"post; record "$*" "$#" "$1" "$10" "${"${10}"}"; }; f; f "a b" "" c; f 1 2 3 4 5 6 7 8 9 ten`;
  try {
    await new DurableExecution(source, { commands, fs }).run();
    assert.deepEqual(calls, [
      [], ["prepost"], ["", "0", "", "0", ""],
      ["a b", "", "c"], ["prea b", "", "cpost"], ["a b  c", "3", "a b", "a b0", ""],
      ["1","2","3","4","5","6","7","8","9","ten"], ["pre1","2","3","4","5","6","7","8","9","tenpost"], ["1 2 3 4 5 6 7 8 9 ten", "10", "1", "10", "ten"],
    ]);
  } finally { await fs.destroy(); }
});

test("return skips inner negation while the caller retains normal conditional status", async () => {
  const fs = createMemoryFuseFileSystem();
  const cases = [
    {source: 'f() { ! { ! return 7; }; missing; }; f', status:7},
    {source: 'f() { return 7; }; ! f', status:0},
    {source: 'f() { return nope; missing; }; f', status:2},
    {source: 'f() { return 257; }; f', status:1},
    {source: 'f() { return 1 2; }; f; missing', status:1},
    {source: 'f() { return --; }; absent; f', status:127},
  ];
  const commands = new CommandRegistry([{name:"missing",execute:()=>{assert.fail("return did not skip remaining commands");}}]);
  try {
    for (const fixture of cases) {
      let execution = new DurableExecution(fixture.source, { commands, fs });
      for (let count = 0; count < 80; count++) {
        const event = await execution.step();
        execution = DurableExecution.restore(fixture.source, execution.snapshot(), { invocations: execution.invocations, commands, fs, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
        if (event.kind === "finished") break;
      }
      assert.equal(execution.executionState, "finished");
      assert.equal(execution.result.exitCode, fixture.status, fixture.source);
    }
  } finally { await fs.destroy(); }
});

test("break cannot escape its function's loop scope and return/local require a call", async () => {
  const fs = createMemoryFuseFileSystem();
  const calls: string[][] = [];
  const commands = new CommandRegistry([{name:"record",execute: context => {calls.push([...context.args]); return {exitCode:0};}}]);
  try {
    const source = 'f() { break; record f; }; for x in a b; do f; record "$x"; done; return 7; record "$?"; local x=bad; record "$?" "$x"';
    const result = await new DurableExecution(source, {commands, fs}).run();
    assert.deepEqual(calls, [["f"],["a"],["f"],["b"],["2"],["1","b"]]);
    assert.equal(result.exitCode,0);
  } finally { await fs.destroy(); }
});

test("recursion uses durable frames and preserves call-depth ceilings", async () => {
  const fs = createMemoryFuseFileSystem();
  const commands = new CommandRegistry();
  const source = 'f() { local x="$1"; f next; }; f first';
  let execution = new DurableExecution(source, {commands, fs, limits:{maxCallDepth:3}});
  try {
    await assert.rejects(async () => {
      for (let count = 0; count < 100; count++) {
        await execution.step();
        execution = DurableExecution.restore(source, execution.snapshot(), { invocations: execution.invocations,commands, fs, limits:{maxCallDepth:30}, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings});
      }
    }, /call depth limit/i);
  } finally { await fs.destroy(); }
});

test("recursive returns restore each local scope and the caller's arguments", async () => {
  const fs = createMemoryFuseFileSystem();
  const calls: string[][] = [];
  const commands = new CommandRegistry([
    {name:"outer", execute: context => ({exitCode:Number(context.args[0] !== "outer")})},
    {name:"record", execute: context => {calls.push([...context.args]); return {exitCode:0};}},
  ]);
  const source = 'x=global; f() { local x="$1"; if outer "$x"; then f inner; fi; record "$x" "$1"; return 3; }; f outer; record "$x" "$?" "$#"';
  let execution = new DurableExecution(source, {commands, fs});
  try {
    for (let count = 0; count < 160; count++) {
      const event = await execution.step();
      execution = DurableExecution.restore(source, execution.snapshot(), { invocations: execution.invocations,commands, fs, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings});
      if (event.kind === "finished") break;
    }
    assert.equal(execution.executionState,"finished");
    assert.deepEqual(calls, [["inner","inner"],["outer","outer"],["global","3","0"]]);
  } finally { await fs.destroy(); }
});

test("unset exported locals and exit cleanup remain valid across checkpoints", async () => {
  const fs = createMemoryFuseFileSystem();
  const calls: Readonly<Record<string,string>>[] = [];
  const commands = new CommandRegistry([{name:"record",execute:context=>{calls.push({...context.env}); return {exitCode:0};}}]);
  const source = 'f() { local x; record; local y=inside; exit 7; }; f arg; record';
  let execution = new DurableExecution(source, {commands, fs, env:{x:"global"}});
  try {
    for (let count=0; count<100; count++) {
      const event = await execution.step();
      execution = DurableExecution.restore(source,execution.snapshot(),{ invocations: execution.invocations,commands,fs, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings});
      if(event.kind === "finished") break;
    }
    assert.equal(execution.executionState,"finished");
    assert.equal(execution.result.exitCode,7);
    assert.deepEqual(calls,[{}]);
    const saved=JSON.parse(execution.snapshot());
    assert.deepEqual(saved.variables,{"x":"global","FUNCNAME":{"kind":"indexed","elements":[],"callStack":true,"unassigned":true},"BASH_SOURCE":{"kind":"indexed","elements":[],"callStack":true},"BASH_ARGC":{"kind":"indexed","elements":[],"callStack":true,"argumentStack":{"count":true,"values":null}},"BASH_ARGV":{"kind":"indexed","elements":[],"callStack":true,"argumentStack":{"count":false,"values":null}},"BASH_LINENO":{"kind":"indexed","elements":[],"callStack":true},"LINENO":{"kind":"line","value":"1"},"BASH_ARGV0":{"kind":"shell-name","value":"safe-bash-core-durable"},"BASH_COMMAND":{"kind":"command","value":"","current":"exit 7"},"BASHPID":{"kind":"pid","value":"2","pid":"2"},"PPID":"1","RANDOM":{"kind":"random","value":""},"SRANDOM":{"kind":"srandom"},"EPOCHSECONDS":{"kind":"epoch-seconds"},"EPOCHREALTIME":{"kind":"epoch-realtime"},"SECONDS":{"kind":"seconds","value":"0"},"BASH_SUBSHELL":{"kind":"subshell","value":"0","level":0},"OPTIND":"1","OPTERR":"1","PIPESTATUS":{"kind":"indexed","elements":[["0","0"]]}});
    assert.deepEqual(saved.positional,[]);
  } finally { await fs.destroy(); }
});

test("tightening call depth at function entry prevents scope and body effects", async () => {
  const fs = createMemoryFuseFileSystem();
  const commands = new CommandRegistry([{name:"effect",execute:()=>{assert.fail("entered disallowed call");}}]);
  const source = 'f() { effect; }; x=pending f';
  const execution = new DurableExecution(source,{commands,fs,env:{x:"original"}});
  try {
    for(let count=0;count<10;count++) if((await execution.step()).kind === "function-enter") break;
    assert.equal(JSON.parse(execution.snapshot()).variables.x,"original");
    const restored = DurableExecution.restore(source, execution.snapshot(), { invocations: execution.invocations,commands,fs,limits:{maxCallDepth:0}, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings});
    await assert.rejects(restored.run(),/call depth limit/i);
  } finally { await fs.destroy(); }
});

test("function checkpoints reject wrong bodies, scopes, argument vectors and old formats", async () => {
  const fs = createMemoryFuseFileSystem();
  const commands = new CommandRegistry();
  const source = 'f() { local x=inside; }; f arg';
  const execution = new DurableExecution(source,{commands,fs});
  try {
    for(let count=0;count<10;count++) if((await execution.step()).kind === "function-enter") break;
    const snapshot=execution.snapshot();
    const mutate:((value:{version:number; functions:{body:number}[]; positional:unknown; frames:Record<string,unknown>[]})=>void)[] = [
      value=>{value.version=4;},
      value=>{value.functions[0]!.body=0;},
      value=>{value.positional=[1];},
      value=>{value.frames.at(-1)!.body=0;},
      value=>{value.frames.at(-1)!.name="other";},
      value=>{value.frames.at(-1)!.args=[1];},
      value=>{value.frames.at(-1)!.locals={x:{value:5,exported:false}};},
      value=>{value.frames.at(-1)!.locals={x:{value:"already",exported:false}};},
    ];
    for(const tamper of mutate) {
      const value=JSON.parse(snapshot); tamper(value);
      assert.throws(()=>DurableExecution.restore(source,JSON.stringify(value),{commands,fs}),/snapshot/i);
    }
    for(const invalid of ['f(arg) { local x; }','f() { local x;','f() ( local x;']) {
      assert.throws(()=>new DurableExecution(invalid,{commands,fs}),SyntaxError);
    }
  } finally { await fs.destroy(); }
});

test("a live pause before function cleanup can resume or restore the same scope", async () => {
  const fs = createMemoryFuseFileSystem();
  const calls: string[] = [];
  const commands = new CommandRegistry([{ name: "record", execute: context => {
    calls.push(context.args.join(" ")); return { exitCode: 0 };
  } }]);
  const source = 'x=global; f() { local x=inside; record "$x"; return 7; }; f; record "$x" "$?"';
  const execution = new DurableExecution(source, { commands, fs });
  const reached = Promise.withResolvers<void>();
  const completed = execution.run({ onBoundary: event => {
    if (event.kind === "function-leave") { reached.resolve(); return "pause"; }
  } });
  try {
    await reached.promise;
    await execution.pause();
    assert.deepEqual(calls, ["inside"]);
    assert.equal(JSON.parse(execution.snapshot()).variables.x, "inside");
    const restored = DurableExecution.restore(source, execution.snapshot(), { invocations: execution.invocations, commands, fs, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
    await restored.run();
    assert.deepEqual(calls, ["inside", "global 7"]);
    execution.resume();
    await completed;
    assert.deepEqual(calls, ["inside", "global 7", "global 7"]);
  } finally { await fs.destroy(); }
});

test("positional expansion does not reinterpret ordinary numeric-looking variable names", async () => {
  const fs = createMemoryFuseFileSystem();
  const calls: string[][] = [];
  const commands = new CommandRegistry([{ name: "record", execute: context => {
    calls.push([...context.args]); return { exitCode: 0 };
  } }]);
  try {
    await new DurableExecution('Infinity=variable; function f { record "$Infinity" "${01}"; }; f first', { commands, fs }).run();
    assert.deepEqual(calls, [["variable", "first"]]);
  } finally { await fs.destroy(); }
});
