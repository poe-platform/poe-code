import { expect, test } from "vitest";
import { formatValue, type ScadValue } from "./values.js";

test("admits formatted output incrementally for shared nested values", () => {
  let value: ScadValue = 1;
  for (let i=0;i<15;i++) value=[value,value];
  let bytes=0;
  expect(()=>formatValue(value,true,text=>{
    bytes+=text.length;
    if(bytes>32) throw new Error("output limit");
  })).toThrow("output limit");
  expect(bytes).toBeLessThan(40);
});

test("prints function expressions with their bodies", () => {
  const scope={values:new Map(),functions:new Map(),modules:new Map()};
  const location={file:"test",line:1,column:1,offset:0};
  expect(formatValue({kind:"function",parameters:[],scope,body:{kind:"identifier",name:"x",location}})).toBe("function() x");
});
