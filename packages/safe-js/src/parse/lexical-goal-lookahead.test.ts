import {expect, it} from "vitest";
import {parse, parseEvalScript, parseModule, parseSourceModule} from "./parser.js";
import {Lexer} from "./tokenizer.js";

it.each(['/@/', '/"/', "/'/", '/`/', '/\\//', '/="/', '/=@/', '/0x/', '/1n2/', '/123e/'])(
  "keeps statement lookahead outside regexp contents: %s", literal => {
    const source = `${literal};`;
    expect(() => parseEvalScript(source)).not.toThrow();
    expect(() => parseModule(source)).not.toThrow();
    expect(() => parseSourceModule(source)).not.toThrow();
    expect(() => parse(source)).toThrow("Regular expression literals are not supported");
  }
);

it.each([
  'function f(){ /"/; }', '{ /"/; }', 'if (true) /"/;', 'for (/"/;;) {break;}',
  'do /"/; while(false);', 'label: /"/;', '`${()=>{ /"/; }}`',
  '`${true}@`', "`${false}'`", '`${null}"`',
])("selects regexp and template boundaries before looking ahead: %s", source => {
  expect(() => parseEvalScript(source)).not.toThrow();
  expect(() => parseSourceModule(source)).not.toThrow();
});

it.each(["get", "set", "static get", "static set"])("requires parameters after a computed %s class accessor", modifier => {
  for (const separator of [" ", "\n"]) for (const suffix of ["=1", ";"]) {
    expect(() => parseEvalScript(`class C { ${modifier}${separator}[x] ${suffix} }`)).toThrow(SyntaxError);
  }
});

it("retains computed class accessor methods and fields named get/set", () => {
  expect(() => parseEvalScript("class C { get; set; get [x](){return 1} set [x](value){} }"))
    .not.toThrow();
});

it("applies the regexp allowance to parser-directed token reads", () => {
  const lexer = new Lexer("/@/", {allowRegexLiterals: false});
  expect(() => lexer.readRegexToken(0)).toThrow("Regular expression literals are not supported");
});
