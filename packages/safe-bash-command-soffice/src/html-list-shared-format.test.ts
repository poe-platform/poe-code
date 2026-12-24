import assert from "node:assert/strict";
import {test} from "node:test";
import {PdfDocument} from "@poe-code/pdf-ast";
import {createMemoryFuseFileSystem, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {parseHtmlBlocks} from "./html.js";
import {runSofficeFileCli} from "./index.js";

// Recorded @matbee/libreoffice-converter 2.7.2 WASM PDF labels. TXT uses
// depth-specific bullet glyphs; only numeric labels are compared across formats.
for (const [first, second, labels] of [
  ['ol type="a"', 'ol type="I"', ["a.", "b."]],
  ['ol type="I"', 'ol type="a"', ["I.", "II."]],
  ["ol", 'ol type="a"', ["1.", "2."]],
  ['ol type="1"', 'ol type="a"', ["a.", "b."]],
  ['ol type="a"', 'ol type="1"', ["a.", "b."]],
  ['ol type="a"', "ul", ["a.", "b."]],
  ["ul", 'ol type="a"', ["•", "•"]],
  ['ul type="circle"', 'ul type="square"', ["\ue009", "\ue009"]],
  ['ul type="square"', 'ul type="circle"', ["\ue00b", "\ue00b"]]
] as const) {
  test(`nested ${first} then ${second} share the established level format`, () => {
    const source = `<ol><li>Alpha<${first}><li>ChildOne</li><li>ChildTwo</li></${first.slice(0, 2)}></li>` +
      `<li>Beta<${second}><li>ChildThree</li><li>ChildFour</li></${second.slice(0, 2)}></li><li>Gamma</li></ol>`;
    assert.deepEqual(parseHtmlBlocks(source).map(block => block.text), [
      "1. Alpha", `${labels[0]} ChildOne`, `${labels[1]} ChildTwo`,
      "2. Beta", `${labels[0]} ChildThree`, `${labels[1]} ChildFour`, "3. Gamma"
    ]);
  });
}

test("closing the outer list clears all shared level formats", () => {
  const source = '<ol type="a"><li>Alpha<ol type="I"><li>ChildOne</li></ol></li></ol>' +
    '<ol type="I"><li>Beta<ol type="a"><li>ChildTwo</li></ol></li></ol>';
  assert.deepEqual(parseHtmlBlocks(source).map(block => block.text), ["a. Alpha", "I. ChildOne", "I. Beta", "a. ChildTwo"]);
});

test("each nested depth establishes its own shared format", () => {
  const source = '<ol><li>Alpha<ol type="a"><li>ChildOne<ol type="I"><li>DeepOne</li></ol></li></ol></li>' +
    '<li>Beta<ol type="I"><li>ChildTwo<ol type="a"><li>DeepTwo</li></ol></li></ol></li></ol>';
  assert.deepEqual(parseHtmlBlocks(source).map(block => block.text), [
    "1. Alpha", "a. ChildOne", "I. DeepOne", "2. Beta", "a. ChildTwo", "I. DeepTwo"
  ]);
});

test("non-imported template and table lists cannot define body numbering", () => {
  const source = '<ol><li>Alpha<template><ol type="I"><li>Hidden</li></ol></template>' +
    '<table><tr><td><ol type="I"><li>Cell</li></ol></td></tr></table>' +
    '<ol type="a"><li>ChildOne</li></ol></li><li>Beta<ol type="I"><li>ChildTwo</li></ol></li></ol>';
  assert.deepEqual(parseHtmlBlocks(source).filter(block => block.kind !== "table").map(block => block.text), [
    "1. Alpha", "a. ChildOne", "2. Beta", "a. ChildTwo"
  ]);
});

test("shared formats retain nested starts, item values and restarts at a new parent", () => {
  const source = '<ol><li>Alpha<ol type="a" start="5"><li>ChildOne</li><li value="7">ChildTwo</li></ol></li>' +
    '<li>Beta<ol type="I"><li>ChildThree</li></ol></li>' +
    '<li>Gamma<ol type="I" start="7"><li>ChildFour</li></ol></li></ol>';
  assert.deepEqual(parseHtmlBlocks(source).map(block => block.text), [
    "1. Alpha", "e. ChildOne", "g. ChildTwo", "2. Beta", "a. ChildThree", "3. Gamma", "g. ChildFour"
  ]);
});

const deferred = '<ol><li>Alpha<ol type="1"><li><b>ChildOne</b></li><li>ChildTwo</li></ol></li>' +
  '<li>Beta<ol type="a"><li>ChildThree</li><li>ChildFour</li></ol></li></ol>';
const expected = ["1. Alpha", "a. ChildOne", "b. ChildTwo", "2. Beta", "a. ChildThree", "b. ChildFour"];

test("editable DOCX and ODT imports resolve the earlier unset level format", () => {
  const docx = parseHtmlBlocks(deferred, false, undefined, undefined, true);
  assert.deepEqual(docx.map(block => block.list?.levels[block.list.level]?.format), [0, 4, 4, 0, 4, 4]);
  const odt = parseHtmlBlocks(deferred, false, undefined, undefined, "odt");
  assert.deepEqual(odt.map(block => block.htmlListItems?.at(-1)?.format), ["decimal", "lowerLetter", "lowerLetter", "decimal", "lowerLetter", "lowerLetter"]);
});

test("PDF and TXT commands resolve deferred formats without changing source bytes or inline styles", async () => {
  const filesystem = createMemoryFuseFileSystem(), input = new TextEncoder().encode(deferred);
  await writeFuseFile(filesystem, "/list.html", input);
  for (const format of ["pdf", "txt"]) {
    const result = await runSofficeFileCli(["--headless", "--convert-to", format, "--outdir", "/output", "/list.html"], {
      filesystem, stdout: {async write() {}}, stderr: {async write(bytes) {assert.fail(new TextDecoder().decode(bytes));}}
    });
    assert.equal(result.exitCode, 0);
    const output = await readFuseFile(filesystem, `/output/list.${format}`);
    const lines = format === "pdf" ? PdfDocument.load(output).extractPages({mode: "raw"}).flatMap(page => page.blocks.flatMap(block => block.lines.map(line => line.text)))
      : new TextDecoder().decode(output).trim().split("\n").map(line => line.trim());
    assert.deepEqual(lines, expected);
    assert.deepEqual(await readFuseFile(filesystem, "/list.html"), input);
  }
  const child = parseHtmlBlocks(deferred)[1]!;
  assert.ok(child.styles?.some(style => style.bold && child.text!.slice(style.start, style.end) === "ChildOne"));
});
