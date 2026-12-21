import { mkdirFusePath } from "@poe-code/safe-fs/runtime-core";
import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { PagedStorage } from "@poe-code/safe-fs/storage";
import { TextStore } from "safe-bash-command-html-to-markdown/stored-text";
import { DocumentStore } from "./document-store.js";
import { parseStoredHtml } from "./stored-parser.js";
import { serializeStoredHtml } from "./stored-serializer.js";
import { serializeHtml } from "./serializer.js";
import { selectStoredHtml } from "./stored-selectors.js";
import { selectHtml } from "./selectors.js";
import { parseHtmlSync } from "./tree.js";
import type { HtmlNode } from "./contracts.js";
import { independentFixtures } from "./independent-fixtures.js";

function plain(node: HtmlNode): unknown {
  return { kind: node.kind, name: node.name, data: node.data, namespace: node.namespace,
    attributes: node.attributes.map(a => ({ ...a })), children: node.children.map(plain),
    template: node.templateContents ? plain(node.templateContents) : null };
}

for (const [name, input] of [...independentFixtures.map(([name, input]) => [name, input] as const),
  ["empty-attribute-merges", '<html id="root"><html><head></head><body class="body"><body><p>alice</p><p title="&amp;">bob</p><html lang="en"><body id="main">'],
  ["adoption", "<b><i>one</b>two</i><b><p>three</b>four"],
  ["foster", "<table><b>before<tr><td>A<i>B</table>after"],
  ["scope", "<p>A<button><div>B</div></p>C</button><li>D<li>E"],
  ["foreign", '<math><annotation-xml encoding="text/html"><p>X</p></annotation-xml></math><svg><g xml:lang="en"><![CDATA[a<b]]></g></svg>'],
  ["normalization", "\ufeff<p>\r\nx\ufeff\ry</p>"],
  ["script", "<script><!--<script>x</script>--></script><p>end"],
  ["template", "<template><table><b>x<tr><td>y</template><p>z"],
  ["attribute-windows", `<p id="target" class="${"x".repeat(2050)} chosen" data-v="ABC-${"x".repeat(4093)} Needle tail">value</p>`],
  ["unicode-tag-case", "<xΣ>a</xΣ>b</xς>c<xİ>d</xi̇>e"],
  ["long-unicode-tag-case", `<xΣ${"́".repeat(2050)}>a</xς${"́".repeat(2050)}>b<xΣ${"́".repeat(2050)}Y>c</xσ${"́".repeat(2050)}y>d`],
  ["long-tag-identity", `<x${"a".repeat(2050)}>a<y${"b".repeat(2050)}>b</x${"a".repeat(2050)}>c`],
  ["long-foreign-attributes", `<svg><g xml:${"a".repeat(2050)}="x" viewbox="v" xmlns="u"/></svg>`],
  ["long-merged-attributes", `<html ${"x".repeat(2050)}="a"><html ${"x".repeat(2050)}="b"><body ${"y".repeat(2050)}="1"><body ${"z".repeat(2050)}="2">text`],
  ["markers", "<table><caption><b>a</caption><tr><td><i>b<td>c</table><p>d"],
  ["select", "<select><optgroup><option>a<optgroup><option>b</select><p>c"],
  ["columns", "<table><colgroup>  x<tr><td>y</table>"],
  ["combinator-backtracking", "<section><div><p>A</p><p>B</p>text<p>C</p><aside><p>D</p></aside></div></section><div><p>E</p></div>"],
] as readonly (readonly [string, string])[]) {
  test(`stored tree recovery matches the existing parser: ${name}`, async () => {
    const fs = createMemoryFuseFileSystem();
  const core = fs; await mkdirFusePath(fs, "/scratch");
    const options = { signal: new AbortController().signal };
    const storage = new PagedStorage({ fs: core, cwd: "/scratch", env: {}, ...options }, 2);
    const tree = new DocumentStore(storage), text = new TextStore(storage);
    const string = async (id: number) => { let result = ""; for await (const chunk of text.chunks(id)) result += chunk; return result; };
    const materialize = async (id: number): Promise<unknown> => {
      const node = await tree.read(id), attributes = [], children = [];
      for await (const a of tree.attributes(id)) attributes.push({ name: await string(a.name), value: await string(a.value), namespace: a.namespace });
      for await (const child of tree.children(id)) children.push(await materialize(child));
      return { kind: node.kind, name: await string(node.name), data: await string(node.data), namespace: node.namespace,
        attributes, children, template: node.templateContents ? await materialize(node.templateContents) : null };
    };
    async function* source() { const bytes = new TextEncoder().encode(input); for (let offset = 0; offset < bytes.length; offset += 3) yield bytes.slice(offset, offset + 3); }
    try {
      const root = await parseStoredHtml(source(), tree, text, storage, options);
      const ordinary = parseHtmlSync(input, options);
      assert.deepEqual(await materialize(root), plain(ordinary));
      for (const mode of ["normalized", "pretty"] as const) {
        let rendered = "";
        for await (const piece of serializeStoredHtml(root, tree, text, options, mode)) rendered += piece;
        assert.equal(rendered, serializeHtml(ordinary, options, mode), mode);
      }
      for (const selector of ["*", "p", "body > *", "p + p", "p ~ p", "div p", "body * > p ~ p", "body :not(aside) p", "section > div p + p", "div,p", "[href]", "[id=I]", "[title*=b]", ".chosen", "#target", "[data-v^=abc- i]", "[data-v$=TAIL i]", "[data-v*=Needle]", "[data-v~=Needle]", "[data-v|=ABC]", ":first-child", ":last-child", ":nth-child(2n+1)", ":nth-last-of-type(2)", ":only-of-type", ":not(p)", ":empty", ":root", ":any-link"]) {
        const actual = [];
        for await (const selected of selectStoredHtml(root, selector, tree, text, storage, options)) actual.push(await materialize(selected));
        assert.deepEqual(actual, [...selectHtml(ordinary, selector, options)].map(plain), selector);
      }
    } finally { await storage.close(); }
  });
}

test("edge sibling selectors do not rescan the full parent for every candidate", async () => {
  const fs = createMemoryFuseFileSystem();
  const core = fs; await mkdirFusePath(fs, "/scratch");
  const options = { signal: new AbortController().signal };
  const storage = new PagedStorage({ fs: core, cwd: "/scratch", env: {}, ...options }, 2);
  let checking = false, reads = 0;
  const tree = new DocumentStore(storage, () => { if (checking && ++reads > 20000) throw new Error("Quadratic sibling scan"); });
  const text = new TextStore(storage), name = await text.from("p"), root = await tree.create("document");
  let first = 0, last = 0;
  try {
    for (let i = 0; i < 256; i++) {
      const node = await tree.create("element", { name }); await tree.attach(root, node);
      if (!first) first = node; last = node;
      await tree.attach(root, await tree.create("comment"));
    }
    checking = true;
    for (const [selector, expected] of [["p:first-child", first], ["p:last-child", last], ["p:first-of-type", first], ["p:last-of-type", last], ["p:only-child", 0], ["p:only-of-type", 0], ["p:nth-child(256)", last], ["p:nth-last-child(256)", first], ["p:nth-of-type(256)", last], ["p:nth-last-of-type(256)", first]] as const) {
      reads = 0;
      const actual = [];
      for await (const node of selectStoredHtml(root, selector, tree, text, storage, options)) actual.push(node);
      assert.deepEqual(actual, expected ? [expected] : []);
      assert.ok(reads < 256 * 30, `${selector}: ${reads} reads`);
    }
  } finally { await storage.close(); }
});

test("stored sibling ranks follow mutations during live selection", async () => {
  const fs = createMemoryFuseFileSystem();
  const core = fs; await mkdirFusePath(fs, "/scratch");
  const options = { signal: new AbortController().signal };
  const storage = new PagedStorage({ fs: core, cwd: "/scratch", env: {}, ...options }, 2);
  const tree = new DocumentStore(storage), text = new TextStore(storage);
  const root = await tree.create("document"), nodes = [];
  try {
    for (let i = 0; i < 4; i++) {
      const node = await tree.create("element", { name: await text.from("p") });
      nodes.push(node); await tree.attach(root, node);
    }
    const selected = selectStoredHtml(root, ":nth-child(2n+1)", tree, text, storage, options);
    assert.equal((await selected.next()).value, nodes[0]);
    await tree.detach(nodes[1]!);
    assert.equal((await selected.next()).value, nodes[3]);
    assert.equal((await selected.next()).done, true);
  } finally { await storage.close(); }
});

test("stored type ranks distinguish namespaces, equal ropes and colliding names", async () => {
  const fs = createMemoryFuseFileSystem();
  const core = fs; await mkdirFusePath(fs, "/scratch");
  const options = { signal: new AbortController().signal };
  const storage = new PagedStorage({ fs: core, cwd: "/scratch", env: {}, ...options }, 2);
  const tree = new DocumentStore(storage), text = new TextStore(storage);
  const root = await tree.create("document"), expected = [];
  const long = "x".repeat(2050);
  try {
    for (const [name, namespace, second] of [[long, "html", false], [long, "svg", false], [long, "html", true], [long, "svg", true], ["costarring", "html", false], ["liquid", "html", false], ["costarring", "html", true], ["liquid", "html", true]] as const) {
      const node = await tree.create("element", { name: await text.from(name), namespace });
      await tree.attach(root, node); if (second) expected.push(node);
    }
    const actual = [];
    for await (const node of selectStoredHtml(root, ":nth-of-type(2)", tree, text, storage, options)) actual.push(node);
    assert.deepEqual(actual, expected);
  } finally { await storage.close(); }
});
