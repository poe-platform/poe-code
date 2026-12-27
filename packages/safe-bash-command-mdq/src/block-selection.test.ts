import assert from "node:assert/strict";
import test from "node:test";
import type { CommandContext } from "safe-bash-contracts/command";
import { MdqBudget, admitLimits } from "./budget.js";
import { parseDocument, plain } from "./document.js";
import { parseQuery, select } from "./query.js";

const budget = (work = Infinity): MdqBudget => new MdqBudget(
  { signal: new AbortController().signal } as CommandContext, admitLimits({ work })
);

for (const prefix of ["", "| Note |\n| --- |\n"])
  test(`block selection skips unrelated inline traversal in ${prefix ? "tables" : "paragraphs"}`, async () => {
    const source = "# Other\n\n" + prefix + "[link](/url) **bold** ".repeat(64)
      + "\n\n# Authentication\n\nUse a token.\n";
    const doc = await parseDocument(source, budget());
    const selectionBudget = budget(100);
    const selected = await select(doc, parseQuery("# Authentication", selectionBudget), selectionBudget);
    assert.equal(selected.length, 1);
    assert.equal(plain(selected[0]!.inline), "Authentication");
    assert.equal(plain(selected[0]!.children[0]!.inline), "Use a token.");
  });

for (const reference of ["note[^n]", "**note[^n]**", "| Note |\n| --- |\n| note[^n] |"])
  test(`block selection follows footnotes from ${reference}`, async () => {
    const doc = await parseDocument(`# Other\n\n${reference}\n\n[^n]: # Authentication\n\n    Use a token.\n`, budget());
    const selectionBudget = budget();
    const selected = await select(doc, parseQuery("# Authentication", selectionBudget), selectionBudget);
    assert.equal(selected.length, 1);
    assert.equal(plain(selected[0]!.inline), "Authentication");
    assert.equal(plain(selected[0]!.children[0]!.inline), "Use a token.");
  });
