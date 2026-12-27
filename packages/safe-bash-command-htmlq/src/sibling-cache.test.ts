import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { mkdirFusePath } from "@poe-code/safe-fs/runtime-core";
import { PagedStorage } from "@poe-code/safe-fs/storage";
import { TextStore } from "safe-bash-command-html-to-markdown/stored-text";
import { HtmlBudget } from "./contracts.js";
import { DocumentStore } from "./document-store.js";
import { SelectorParser, selectHtml } from "./selectors.js";
import { parseStoredHtml } from "./stored-parser.js";
import { parseHtmlSync } from "./tree.js";
import { StoredQueries, selectStoredHtml } from "./stored-selectors.js";

for (const headingFirst of [false, true]) {
  test(`general siblings reuse ${headingFirst ? "successful" : "failed"} prefixes`, async () => {
    const fs = createMemoryFuseFileSystem();
    await mkdirFusePath(fs, "/scratch");
    const options = { signal: new AbortController().signal };
    const storage = new PagedStorage({ fs, cwd: "/scratch", env: {}, ...options }, 2);
    let reads = 0, checking = false;
    const tree = new DocumentStore(storage, () => {
      if (checking) assert.ok(++reads < 8000, "quadratic sibling traversal");
    });
    const text = new TextStore(storage), root = await tree.create("document"), paragraphs = [];
    try {
      const heading = await tree.create("element", { name: await text.from("h2") });
      if (headingFirst) await tree.attach(root, heading);
      for (let i = 0; i < 128; i++) {
        const node = await tree.create("element", { name: await text.from("p") });
        await tree.attach(root, node); paragraphs.push(node);
        await tree.attach(root, await tree.create("comment"));
      }
      if (!headingFirst) await tree.attach(root, heading);
      const last = await tree.create("element", { name: await text.from("p") });
      await tree.attach(root, last); paragraphs.push(last);
      checking = true;
      const actual = [];
      for await (const node of selectStoredHtml(root, "h2 ~ p", tree, text, storage, options)) actual.push(node);
      assert.deepEqual(actual, headingFirst ? paragraphs : [last]);
    } finally { await storage.close(); }
  });
}

test("sibling prefix results follow mutations and retain cancellation and limits", async () => {
  const fs = createMemoryFuseFileSystem();
  await mkdirFusePath(fs, "/scratch");
  const controller = new AbortController(), options = { signal: controller.signal };
  const storage = new PagedStorage({ fs, cwd: "/scratch", env: {}, ...options }, 2);
  let abortOnRead = 0;
  const tree = new DocumentStore(storage, () => { if (abortOnRead && --abortOnRead === 0) controller.abort(); });
  const text = new TextStore(storage), root = await tree.create("document");
  try {
    const nodes = [];
    for (const name of ["h2", "p", "p", "p"]) {
      const node = await tree.create("element", { name: await text.from(name) });
      await tree.attach(root, node); nodes.push(node);
    }
    const budget = new HtmlBudget(options), query = new StoredQueries(tree, text, storage, budget);
    const program = new SelectorParser("h2 ~ p", budget).list();
    assert.equal(await query.matches(nodes[3]!, program), true);
    await tree.detach(nodes[0]!);
    assert.equal(await query.matches(nodes[3]!, program), false);
    await tree.attach(root, nodes[0]!, nodes[1]!);
    assert.equal(await query.matches(nodes[3]!, program), true);
    const limited = new StoredQueries(tree, text, storage, new HtmlBudget({ ...options, limits: { retainedBytes: 2 } }));
    const wildcard = new SelectorParser("* ~ *", new HtmlBudget({ ...options })).list();
    await assert.rejects(limited.matches(nodes[3]!, wildcard), { code: "E_LIMIT", resource: "retainedBytes" });
    abortOnRead = 2;
    await assert.rejects(query.matches(nodes[3]!, program), { code: "E_CANCELLED" });
  } finally { await storage.close(); }
});

test("sibling prefixes preserve full-selector backtracking and selector-list isolation", async () => {
  const fs = createMemoryFuseFileSystem();
  await mkdirFusePath(fs, "/scratch");
  const options = { signal: new AbortController().signal };
  const storage = new PagedStorage({ fs, cwd: "/scratch", env: {}, ...options }, 2);
  const tree = new DocumentStore(storage), text = new TextStore(storage);
  const input = "<section><h2>A</h2>text<!--gap--><p>B</p><div><p>C</p><p>D</p></div><p>E</p><h2>F</h2><p>G</p><p>H</p></section><aside><p>I</p><p>J</p></aside>";
  try {
    const root = await parseStoredHtml((async function* () { yield new TextEncoder().encode(input); })(), tree, text, storage, options);
    const memory = parseHtmlSync(input, options);
    for (const selector of ["h2 ~ p", "p ~ p", "h2 ~ p ~ p", "h2 + p ~ p", "h2 ~ div p", "section > h2 ~ p", "aside h2 ~ p", "aside p ~ p, h2 ~ p", "h2:nth-child(2) ~ p", "h2:not(:first-child) ~ p", "section p ~ p", "section > h2 ~ div > p + p"]) {
      const actual = [];
      for await (const id of selectStoredHtml(root, selector, tree, text, storage, options)) {
        const child = await tree.read((await tree.read(id)).first);
        let value = "";
        for await (const chunk of text.chunks(child.data)) value += chunk;
        actual.push(value);
      }
      assert.deepEqual(actual, [...selectHtml(memory, selector, options)].map(node => node.children[0]!.data), selector);
    }
  } finally { await storage.close(); }
});

test("sibling prefixes invalidate after attribute replacement and renaming", async () => {
  const fs = createMemoryFuseFileSystem();
  await mkdirFusePath(fs, "/scratch");
  const options = { signal: new AbortController().signal };
  const storage = new PagedStorage({ fs, cwd: "/scratch", env: {}, ...options }, 2);
  const tree = new DocumentStore(storage), text = new TextStore(storage), root = await tree.create("document");
  try {
    const heading = await tree.create("element", { name: await text.from("h2") });
    await tree.attach(root, heading);
    const attribute = await tree.attribute(heading, await text.from("class"), await text.from("ready"), "none");
    const paragraph = await tree.create("element", { name: await text.from("p") });
    await tree.attach(root, paragraph);
    const budget = new HtmlBudget(options), query = new StoredQueries(tree, text, storage, budget);
    const program = new SelectorParser(".ready ~ p", budget).list();
    assert.equal(await query.matches(paragraph, program), true);
    await tree.replaceAttribute(attribute, await text.from("off"));
    assert.equal(await query.matches(paragraph, program), false);
    await tree.replaceAttribute(attribute, await text.from("ready"));
    assert.equal(await query.matches(paragraph, program), true);
    await tree.patchAttribute(attribute, await text.from("id"), "none");
    assert.equal(await query.matches(paragraph, program), false);
    await tree.patchAttribute(attribute, await text.from("class"), "none");
    assert.equal(await query.matches(paragraph, program), true);
  } finally { await storage.close(); }
});
