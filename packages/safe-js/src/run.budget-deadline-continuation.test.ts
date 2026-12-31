import {expect, it, vi} from "vitest";
import {Budget, dump, run} from "./index.js";

it("saves a frame at an expired deadline without repeating a completed host effect", async () => {
  vi.useFakeTimers({toFake:["Date"]});
  try {
    vi.setSystemTime(10000);
    const effect = vi.fn(() => {vi.setSystemTime(12000);});
    const source = "effect();let value=0;for(let i=0;i<2000;i++)value+=i;return value";
    const execution = run(source,{bindings:{effect},budget:new Budget({deadline:11000})});
    await expect(execution).rejects.toMatchObject({code:"budgetExceeded",budget:"deadline"});
    const snapshot=JSON.parse(await dump(execution,{onFailure:"checkpoint"}));
    expect(snapshot.execution).toBeDefined();
    expect(await run(source,{snapshot,bindings:{effect},budget:new Budget({deadline:13000})}))
      .toMatchObject({ok:true,returnValue:1999000});
    expect(effect).toHaveBeenCalledOnce();
  } finally {vi.useRealTimers();}
});
