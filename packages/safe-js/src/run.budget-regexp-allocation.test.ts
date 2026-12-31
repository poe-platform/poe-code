import {expect, it, vi} from "vitest";
import {Budget, dump, run, type RunSnapshot} from "./index.js";

it.each([
  {name: "constructor", body: "const r=new RegExp(pattern,'u');return [r.test('bc'),calls]", limits:{regexCompileAllocations:30}, budget:"dataSize"},
  {name: "compile", body: "const r=new RegExp();r.compile(pattern,'u');return [r.test('bc'),calls]", limits:{regexCompileAllocations:50}, budget:"dataSize"},
  {name: "string pattern", body: "return ['bc'.match(pattern)[0],calls]", limits:{regexCompileAllocations:30}, budget:"dataSize"},
  {name: "array admission", body: "const r=new RegExp(pattern);return [r.test('bc'),calls]", limits:{arrayLength:1}, budget:"arrayLength"},
  {name: "source admission", body: "const r=new RegExp(pattern);return [r.test('bc'),calls]", limits:{regexSourceLength:2}, budget:"stringLength"},
  {name: "data admission", body: "const r=new RegExp(pattern);return [r.source.length,calls]", limits:{dataSize:3000}, budget:"dataSize"}
])("recovers RegExp $name without repeating prior effects or conversions", async ({name,body,limits,budget}) => {
  const pattern = name === "data admission" ? "'x'.repeat(2000)" : "'a|bc'";
  const source = `effect();let calls=0;const pattern={toString(){calls++;return ${pattern};}};${body}`;
  const effect = vi.fn();
  let snapshot: RunSnapshot | undefined;
  for (let failure=0;failure<2;failure++) {
    const task=run(source,{snapshot,bindings:{effect},budget:new Budget(limits)});
    await expect(task).rejects.toMatchObject({budget});
    expect(effect).toHaveBeenCalledOnce();
    snapshot=JSON.parse(await dump(task,{onFailure:"checkpoint"}));
    expect(snapshot!.execution).toBeDefined();
    if (name === "compile") expect(Object.values(snapshot!.heap ?? {}).some(node => node.kind === "reflection-frame" && node.operation === "RegExp.compile")).toBe(true);
  }
  for (let cycle=0;cycle<2;cycle++)
    expect(await run(source,{snapshot,bindings:{effect},budget:new Budget({dataSize:100000,arrayLength:10000})}))
      .toMatchObject({ok:true,returnValue:[name === "string pattern" ? "bc" : name === "data admission" ? 2000 : true,1]});
  expect(effect).toHaveBeenCalledOnce();
});

it("retains the completed parser when its final data charge fails", async () => {
  const source = "effect();let calls=0;const r=new RegExp({toString(){calls++;return '(ab|c)+?';}});return [r.test('ab'),calls]";
  const original = Budget.prototype.resizeCompileTicket, effect = vi.fn();
  const charge = vi.spyOn(Budget.prototype,"resizeCompileTicket").mockImplementation(function(ticket,usage) {
    return original.call(this,ticket,new Error().stack?.includes("at RegexCompileGuard.retain (") ? 1e9 : usage);
  });
  const task=run(source,{bindings:{effect},budget:new Budget({dataSize:100000})});
  try {await expect(task).rejects.toMatchObject({budget:"dataSize"});}
  finally {charge.mockRestore();}
  const snapshot: RunSnapshot=JSON.parse(await dump(task,{onFailure:"checkpoint"}));
  expect(snapshot.execution).toBeDefined();
  const heap = snapshot.heap as Record<string, any>;
  const frame = Object.values(heap).find(node => node.kind === "reflection-frame" && node.operation === "RegExp.create");
  const parser = heap[heap[frame.state.id].entries.parser.id].entries;
  expect(heap[heap[parser.frames.id].items[0].id].entries).toMatchObject({kind:"pattern",step:4});
  for (let cycle=0;cycle<2;cycle++)
    expect(await run(source,{snapshot,bindings:{effect}})).toMatchObject({ok:true,returnValue:[true,1]});
  expect(effect).toHaveBeenCalledOnce();
});
