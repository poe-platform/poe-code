import {expect, it} from "vitest";
import {parseEvalScript} from "./parser.js";

it.each(["[(a=1)]", "{a:(b=1)}", "{a:([b]=[])}", "[([a]=[])]", "{a:({b}=x)}"])(
  "rejects a parenthesized initializer when converting %s to a pattern", pattern => {
    for (const source of [`(${pattern})=>0`, `(${pattern}=x)`, `for(${pattern} of []){}`])
      expect(() => parseEvalScript(source)).toThrow(SyntaxError);
  }
);

it.each([
  "[(a=1)]", "({a:(b=1)})", "([a=(b=1)] = x)", "({a:b=(c=1)} = x)",
  "([a=(b=1)])=>a", "({a:b=(c=1)})=>b", "([(a)=1] = x)", "({a:(b)=1} = x)",
  "async(a=()=>await)=>a", "async(a=function(await){return await})=>a",
])("keeps parentheses in expressions and nested function bodies valid: %s", source => {
  expect(() => parseEvalScript(source)).not.toThrow();
});

it.each(["", "static "])("inherits async parameter grammar in %sclass field initializers", modifier => {
  for (const initializer of ["await", "(await)=>0"]) {
    // FieldDefinition uses Initializer[+In, ?Yield, ?Await] in current ECMA-262.
    expect(() => parseEvalScript(`async(a=class{${modifier}x=${initializer}})=>a`)).toThrow(SyntaxError);
  }
  expect(() => parseEvalScript(`async(a=class{${modifier}x=()=>await})=>a`)).not.toThrow();
  expect(() => parseEvalScript(`async(a=class{${modifier}x=function(await){}})=>a`)).not.toThrow();
});
