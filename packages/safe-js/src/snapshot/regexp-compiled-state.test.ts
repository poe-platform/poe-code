import { expect, it, vi } from "vitest";
import { Budget, dump, run } from "../index.js";
import { storePrototype } from "../interp/object-model.js";
import * as parser from "../interp/regex/parse.js";
import { matchRegex } from "../interp/regex/engine.js";
import { createSandboxRegex, getSandboxRegexPattern, type SandboxRegex } from "../interp/values.js";
import { restore } from "./restore.js";
import { serialize } from "./serialize.js";
import { restore as validatePublicSnapshot } from "../restore.js";
import { SnapshotValidationError } from "./validation.js";
import { regexCompiledData } from "../interp/regex/compile-guard.js";

it.each([
  ["property syntax", "[\\p{ASCII}]", "u", (item: any) => { item.value = "ASCII}|a|\\p{ASCII"; }],
  ["unknown property", "[\\p{ASCII}]", "u", (item: any) => { item.value = "NotAProperty"; }],
  ["property string kind", "[\\p{ASCII}]", "v", (item: any) => { item.strings = true; }],
  ["empty range", "[a-z]", "u", (item: any) => { item.from = ""; }],
  ["reversed range", "[a-z]", "u", (item: any) => { item.from = "z"; item.to = "a"; }],
  ["wide character", "[a]", "u", (item: any) => { item.value = "ab"; }],
  ["infinite minimum", "a{2}", "", (item: any) => { item.min = {kind: "number", value: "Infinity"}; }],
  ["negative bigint minimum", "a{9007199254740993}", "", (item: any) => { item.min = {kind: "bigint", value: "-1"}; }],
  ["noncanonical bigint maximum", "a{0,9007199254740993}", "", (item: any) => { item.max = {kind: "bigint", value: "01"}; }],
  ["reversed bigint bounds", "a{9007199254740992,9007199254740993}", "", (item: any) => {
    item.min = {kind: "bigint", value: "9007199254740993"}; item.max = {kind: "bigint", value: "9007199254740992"};
  }]
])("rejects compiled %s before restoring", (_name, pattern, flags, corrupt) => {
  const source = "await task()", regex = createSandboxRegex(pattern as string, flags as string);
  const snapshot = JSON.parse(JSON.stringify(serialize({source, currentAstNodeId: 1,
    scopeChain: [{id: "module", bindings: {regex}}], callStack: [], pendingPromises: [], moduleBindings: {}})));
  const item = Object.values(snapshot.heap).map((node: any) => node.entries).find((node: any) => ["property", "range", "character", "quantifier"].includes(node?.type));
  (corrupt as (item: any) => void)(item);
  expect(() => restore(snapshot, {source, budget: new Budget()})).toThrow(SnapshotValidationError);
});

it("rejects shared compiled AST branches without expanding their paths", () => {
  const source = "await task()", regex = createSandboxRegex("ab");
  const snapshot = JSON.parse(JSON.stringify(serialize({source, currentAstNodeId: 1,
    scopeChain: [{id: "module", bindings: {regex}}], callStack: [], pendingPromises: [], moduleBindings: {}})));
  const sequence = Object.values(snapshot.heap).map((node: any) => node.entries).find((node: any) => node?.type === "sequence") as any;
  const elements = Array.isArray(sequence.elements) ? sequence.elements : snapshot.heap[sequence.elements.id].items;
  elements[1] = elements[0];
  expect(() => restore(snapshot, {source, budget: new Budget()})).toThrow(SnapshotValidationError);
});

it("keeps restored compiled internals immutable even when another root aliases them", () => {
  const source = "await task()", regex = createSandboxRegex("a"), pattern = getSandboxRegexPattern(regex);
  const snapshot = JSON.parse(JSON.stringify(serialize({source, currentAstNodeId: 1,
    scopeChain: [{id: "module", bindings: {regex, alias: pattern as any}}], callStack: [], pendingPromises: [], moduleBindings: {}})));
  const restored = restore(snapshot, {source, budget: new Budget()}).currentScope;
  const lookup = restored.lookup("regex"), alias = restored.lookup("alias");
  if (!lookup.found || !alias.found) throw new Error("Missing bindings");
  expect(() => { (alias.value as any).body.value = "b"; }).toThrow(TypeError);
  expect(matchRegex(getSandboxRegexPattern(lookup.value as SandboxRegex), "a")).toMatchObject({text: "a"});
});

it("measures deeply nested compiled patterns without the native call stack", () => {
  const pattern = parser.parseRegex("");
  for (let depth = 0; depth < 20000; depth++) pattern.body = {type: "group", capturing: false, body: pattern.body};
  // A fresh record has no cached compile measurement.
  expect(regexCompiledData({...pattern}).units).toBe(100012);
});

it("restores deeply nested compiled data without overflowing accounting", () => {
  const source = "await task()", regex = createSandboxRegex("a");
  const snapshot = JSON.parse(JSON.stringify(serialize({source, currentAstNodeId: 1,
    scopeChain: [{id: "module", bindings: {regex}}], callStack: [], pendingPromises: [], moduleBindings: {}})));
  const saved = Object.values(snapshot.heap).find((node: any) => node.kind === "regex-object") as any;
  const pattern = snapshot.heap[saved.pattern.id].entries;
  let next = Math.max(...Object.keys(snapshot.heap).map(Number)) + 1;
  for (let depth = 0; depth < 4000; depth++) {
    snapshot.heap[next] = {kind: "object", entries: {type: "group", capturing: false, body: pattern.body}};
    pattern.body = {kind: "ref", id: next++};
  }
  expect(restore(snapshot, {source, budget: new Budget()}).currentScope.lookup("regex").found).toBe(true);
});

it.each([false, true])("restores compiled RegExp data without parsing again (guest state: %s)", guest => {
  const pattern = "(?<part>a|ab)c", flags = "dg", regex = createSandboxRegex(pattern, flags);
  if (guest) storePrototype(regex, null);
  const source = "await task()";
  const snapshot = JSON.parse(JSON.stringify(serialize({ source, currentAstNodeId: 1,
    scopeChain: [{ id: "module", bindings: { regex } }], callStack: [], pendingPromises: [], moduleBindings: {} })));
  const parse = vi.spyOn(parser, "parseRegex");
  try {
    for (let cycle = 0; cycle < 2; cycle++) {
      const restored = restore(snapshot, { source, budget: new Budget() }).currentScope.lookup("regex");
      expect(restored.found).toBe(true);
      if (!restored.found) throw new Error("Missing regex");
      expect(matchRegex(getSandboxRegexPattern(restored.value as SandboxRegex), "abc")).toMatchObject({
        text: "abc", captures: ["ab"], groups: { part: "ab" }, indices: [[0, 3], [0, 2]]
      });
    }
    expect(parse.mock.calls.filter(([source]) => source === pattern)).toHaveLength(0);
  } finally { parse.mockRestore(); }
});

it("keeps completed RegExp compilation through public JSON checkpoints", async () => {
  const pattern = "(?<part>a|ab)c";
  const source = `const regex = new RegExp(${JSON.stringify(pattern)}, "dg"); await 0; const match = regex.exec("abc"); return [match[0], match.groups.part, regex.lastIndex];`;
  const initial = run(source), snapshot = JSON.parse(await dump(initial));
  const expected = { ok: true, returnValue: ["abc", "ab", 3] };
  expect(await initial).toMatchObject(expected);
  const parse = vi.spyOn(parser, "parseRegex");
  try {
    for (let cycle = 0; cycle < 2; cycle++) expect(await run(source, { snapshot })).toMatchObject(expected);
    expect(parse.mock.calls.filter(([source]) => source === pattern)).toHaveLength(0);
  } finally { parse.mockRestore(); }
});

it.each([
  ["a+?b", "g", "aaab"], ["(a?){3}b", "", "b"], ["(a(b)?)+", "dg", "aba"],
  ["(?<x>a)|(?<x>b)", "d", "b"], ["(?<x>a|ab)\\k<x>", "", "abab"],
  ["(?<=(a+))b", "g", "aab"], ["(?!(a))b", "", "b"], ["[a-z]+", "i", "aBC"],
  ["[[a-z]&&[^aeiou]]+", "v", "bcd"], ["[\\q{ab|a|}]b", "v", "ab"],
  ["[\\p{RGI_Emoji}--\\q{😀}]", "v", "👨‍👩‍👧‍👦"], ["\\P{ASCII}+", "u", "😀é"],
  ["(?i:a)(?-i:b)", "", "Ab"], ["a{9007199254740991}", "", ""]
])("preserves compiled grammar %s/%s across successive JSON restores", (pattern, flags, input) => {
  const regex = createSandboxRegex(pattern, flags);
  const expected = matchRegex(getSandboxRegexPattern(regex), input);
  const source = "await task()";
  let current = regex;
  for (let cycle = 0; cycle < 2; cycle++) {
    const snapshot = JSON.parse(JSON.stringify(serialize({ source, currentAstNodeId: 1,
      scopeChain: [{ id: "module", bindings: { regex: current } }], callStack: [], pendingPromises: [], moduleBindings: {} })));
    const restored = restore(snapshot, { source, budget: new Budget() }).currentScope.lookup("regex");
    if (!restored.found) throw new Error("Missing regex");
    current = restored.value as SandboxRegex;
    expect(matchRegex(getSandboxRegexPattern(current), input)).toEqual(expected);
  }
});

it.each(["source", "flags", "cycle", "capture count", "group indices"])("rejects inconsistent compiled %s in public checkpoints", async corruption => {
  const source = 'const regex = new RegExp("(?<x>a)", "g"); await 0; return regex.test("a");';
  const initial = run(source), snapshot = JSON.parse(await dump(initial));
  expect(await initial).toMatchObject({ok: true, returnValue: true});
  const record = Object.values(snapshot.heap).find((node: any) => node.kind === "guest-regex") as any;
  const pattern = snapshot.heap[record.pattern.id].entries;
  if (corruption === "source") pattern.source = "b";
  if (corruption === "flags") snapshot.heap[pattern.flags.id].entries.global = false;
  if (corruption === "cycle") snapshot.heap[pattern.body.id].entries.body = pattern.body;
  if (corruption === "capture count") pattern.captureCount++;
  if (corruption === "group indices") {
    const groups = snapshot.heap[pattern.groups.id].entries;
    if (Array.isArray(groups.x)) groups.x[0] = 2;
    else snapshot.heap[groups.x.id].items[0] = 2;
  }
  expect(() => validatePublicSnapshot(snapshot, {source})).toThrow(/compiled RegExp/);
});

it("restores older RegExp records that have no compiled data", () => {
  const source = "await task()", regex = createSandboxRegex("a", "g");
  const snapshot = JSON.parse(JSON.stringify(serialize({ source, currentAstNodeId: 1,
    scopeChain: [{ id: "module", bindings: { regex } }], callStack: [], pendingPromises: [], moduleBindings: {} })));
  for (const node of Object.values(snapshot.heap) as any[]) if (node.kind === "regex-object") delete node.pattern;
  const restored = restore(snapshot, {source, budget: new Budget()}).currentScope.lookup("regex");
  if (!restored.found) throw new Error("Missing regex");
  expect(matchRegex(getSandboxRegexPattern(restored.value as SandboxRegex), "a")).toMatchObject({text: "a"});
});
