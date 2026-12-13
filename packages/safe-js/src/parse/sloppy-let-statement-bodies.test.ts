import { expect, it } from "vitest";
import { run } from "../run.js";

// Recorded with Node.js v26.15.0.
it.each([
  { statement: "for(var x in null) let\n{}", expected: [0, "undefined"] },
  { statement: "for(var x in null) let\nx=1", expected: [1, "undefined"] },
  { statement: "for(var x of []) let\n{}", expected: [0, "undefined"] },
  { statement: "for(;false;) let\nx=1", expected: [1, "undefined"] },
  { statement: "while(false) let\n{}", expected: [0, "undefined"] },
  { statement: "if(false) let\nx=1", expected: [1, "undefined"] },
  { statement: "if(true) let\n{}", expected: [0, "undefined"] },
  { statement: "label: let\n{}", expected: [0, "undefined"] },
  { statement: "label: let\nx=1", expected: [1, "undefined"] },
  { statement: "with({}) let\nx=1", expected: [1, "undefined"] },
  { statement: "var n=0;do let\nwhile(n++===0)", expected: [0, "undefined"] },
  { statement: "let\n{z}={z:3}", expected: [0, "undefined"] },
  { statement: "let\ny=3", expected: [0, "number"] }
])("parses sloppy let according to statement context: $statement", async ({ statement, expected }) => {
  const source = `var let=7,x=0;${statement};return [x,typeof y];`;
  expect(await run("return Function(" + JSON.stringify(source) + ")()")).toMatchObject({
    ok: true,
    returnValue: expected
  });
});

it.each([
  "for(var x in null) let\n[a]=[]",
  "if(false) let x=1",
  "label: let x=1",
  "label: let\n[a]=[]",
  "for(var x in null) const x=1",
  "'use strict';for(var x in null) let\n{}",
  "'use strict';label: let\nx=1"
])("keeps prohibited declarations and strict let rejected: %s", async (source) => {
  expect(
    await run(
      "try{Function(" +
        JSON.stringify(source) +
        ");return 'accepted'}catch(error){return error.name}"
    )
  ).toMatchObject({ ok: true, returnValue: "SyntaxError" });
});
