import assert from "node:assert/strict";
import test from "node:test";
import { parse, serialize, serializeOuter, defaultTreeAdapter, type DefaultTreeAdapterMap } from "parse5";
import { renderHtml } from "./html.js";

test("iterative HTML rendering matches parse5 for malformed mixed markup", () => {
  const chunks = [
    '<div title="&quot;&amp;>😀">', '<svg><use xlink:href="#a"/></svg>', '<math><mi>x</mi></math>',
    '<template><a href="b">hi</a><template>x</template></template>', '<br>', '<base href="/">',
    '<noscript>&amp;<b></noscript>', '<style>a>b</style>', '<script>x < y</script>', '<!--abc-->',
    '<textarea>&lt;&amp;</textarea>', '<table>a<tr><td>b', '</table>', '<x-ab>', '</div>',
    '<iframe>x&amp;y</iframe>', '<template>', '</template>', '<select><option>xx', '<pre>\n   <x>',
    '<span>❤', '<input type="checkbox">', '<svg><foreignObject><div>a</div></foreignObject></svg>', 'abc\0&amp;',
  ];
  let seed = 135;
  for (let index = 0; index < 3000; index++) {
    let text = index % 2 ? "<!doctype html>" : "";
    for (let part = 0; part < index % 48; part++) {
      seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
      text += chunks[seed % chunks.length];
    }
    const document = parse(text);
    assert.equal(renderHtml(document), serialize(document), `control ${index}`);
  }
});

test("parse5 shallow shells pair child containers with their closing tag", () => {
  const document = parse('<!DOCTYPE html><div><span>x</span><br><input><img><svg><foreignObject><p>y</p></foreignObject><image/></svg><math><mi>z</mi></math><template><b>t</b></template></div>');
  const queue: DefaultTreeAdapterMap["parentNode"][] = [document];
  for (const parent of queue) for (const node of parent.childNodes) {
    if (!("tagName" in node)) continue;
    let visited = false;
    const shell = serializeOuter(node, { treeAdapter: { ...defaultTreeAdapter, getChildNodes(container) {
      visited = true;
      queue.push(container);
      return [];
    } } });
    if (visited) assert.ok(shell.endsWith(`</${node.tagName}>`), shell);
    else assert.ok(!shell.includes(`</${node.tagName}>`), shell);
  }
});
