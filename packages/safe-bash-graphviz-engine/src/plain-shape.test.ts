import { expect, test } from "vitest";
import { renderGraph, settings } from "./index.js";

const render = (source: string, format: string) => renderGraph(source, format, "dot", {}, settings({}));
const labels = ['"Hello"', '<<B>Hello</B>>', '<<TABLE><TR><TD PORT="p">Hello</TD></TR><TR><TD>world</TD></TR></TABLE>>'];

test.each(["svg", "json0", "png"])("%s renders plain text and HTML nodes with label-only dimensions", async format => {
  for (const label of labels) for (const dimensions of ["", ',width=8,height=6,margin="2,3"']) {
    const source = `digraph { a [shape=plain,label=${label}${dimensions}] }`;
    const control = `digraph { a [shape=none,width=0,height=0,margin=0,label=${label}] }`;
    const actual = await render(source, format);
    const expected = await render(control, format);
    if (format === "json0") {
      const json = JSON.parse(new TextDecoder().decode(actual));
      const reference = JSON.parse(new TextDecoder().decode(expected));
      expect(json.objects[0]).toMatchObject({ shape: "plain", label: reference.objects[0].label });
      for (const key of ["width", "height", "pos"]) expect(json.objects[0][key]).toEqual(reference.objects[0][key]);
      expect(json.bb).toBe(reference.bb);
    } else expect(actual).toEqual(expected);
  }
});

test("input-only JSON retains explicit plain shape dimensions", async () => {
  const source = 'digraph { a [shape=plain,label=<<B>Hello</B>>,width=8,height=6,margin="2,3"] }';
  const json = JSON.parse(new TextDecoder().decode(await render(source, "dot_json")));
  expect(json.objects[0]).toMatchObject({ shape: "plain", label: "<B>Hello</B>", width: "8", height: "6", margin: "2,3" });
});

test("plain HTML ports survive the public renderer", async () => {
  const source = `digraph { a [shape=plain,label=${labels[2]}]; a:p -> b }`;
  expect(await render(source, "svg")).toEqual(await render(source.replace("shape=plain", "shape=none,width=0,height=0,margin=0"), "svg"));
});
