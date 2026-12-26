import {expect, it} from "vitest";
import {run, dump, Budget} from "./index.js";

it.each([false, true].flatMap(extensions => ["direct", "fulfilled", "rejected"].map(mode => ({extensions, mode}))))(
  "preserves DOMException diagnostics across $mode input and recovery (extensions=$extensions)", async ({extensions, mode}) => {
    const error = new DOMException("missing", "NotFoundError");
    delete error.stack;
    const input = mode === "direct" ? error : mode === "fulfilled" ? Promise.resolve(error) : Promise.reject(error);
    const source = `export default async input => {
      const e = await Promise.resolve(input).then(x=>x,e=>e);
      return [e instanceof Error,e.name,e.message,e.stack];
    };`;
    const original = run(source, {...(extensions ? {extensions: []} : {}), entryPointArgs: [input]});
    const expected = {ok: true, returnValue: [true,"NotFoundError","missing","NotFoundError: missing"]};
    expect(await original).toMatchObject(expected);
    expect(await run(source, {...(extensions ? {extensions: []} : {}), snapshot: JSON.parse(await dump(original))}))
      .toMatchObject(expected);
  }
);

it("does not invoke overridden DOMException diagnostic getters", async () => {
  let reads = 0;
  class CustomException extends DOMException {
    get name() {reads++; return "custom";}
  }
  expect(await run("export default e=>[e.name,e.message];", {
    extensions: [], entryPointArgs: [new CustomException("missing", "NotFoundError")]
  })).toMatchObject({ok: true, returnValue: ["Error","missing"]});
  expect(reads).toBe(0);
});

it("charges native DOMException messages to the string budget", async () => {
  await expect(run("export default () => 1;", {
    extensions: [], entryPointArgs: [new DOMException("x".repeat(100), "Error")],
    budget: new Budget({stringLength: 32})
  })).rejects.toMatchObject({budget: "stringLength", current: 100, limit: 32});
});
