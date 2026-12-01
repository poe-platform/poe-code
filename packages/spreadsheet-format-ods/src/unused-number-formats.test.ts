import { expect, it } from "vitest";
import { parseXml } from "@poe-code/safe-fs/xml";
import { readOdfStyles } from "./odf.js";

const definitions = `
<number:text-style style:name="unused"><number:text-content/>
  <style:map style:condition="value()&gt;0.1" style:apply-style-name="target"/>
  <style:map style:condition="value()&gt;0.1" style:apply-style-name="target"/>
  <style:map style:condition="value()&lt;=0.1" style:apply-style-name="target"/>
</number:text-style>
<number:number-style style:name="target"><number:number number:decimal-places="2"/>
  <style:map style:condition="value()&gt;0" style:apply-style-name="unused"/>
</number:number-style>
<style:style style:name="unused-cell" style:family="table-cell" style:data-style-name="unused"/>
<style:style style:name="child" style:family="table-cell" style:parent-style-name="unused-cell"/>
<number:number-style style:name="used"><number:number number:decimal-places="1"/>
  <style:map style:condition="value()&gt;0" style:apply-style-name="target"/>
</number:number-style>
<style:style style:name="cell" style:family="table-cell" style:data-style-name="used"/>
`;
function root(extra = "") {
  return parseXml(`<office:document xmlns:office="urn:oasis:names:tc:opendocument:xmlns:office:1.0"
    xmlns:style="urn:oasis:names:tc:opendocument:xmlns:style:1.0"
    xmlns:number="urn:oasis:names:tc:opendocument:xmlns:datastyle:1.0">
    <office:styles>${definitions}${extra}</office:styles></office:document>`);
}

it("ignores unused conditional styles and map cycles, preserving used target sections", () => {
  let charged = 0;
  const styles = readOdfStyles([root()], n => { charged += n ?? 1; });
  expect(styles.resolve("cell")?.format).toBe("[>0]0.00;0.0");
  const before = charged;
  expect(styles.resolve("cell")?.format).toBe("[>0]0.00;0.0");
  expect(charged).toBe(before);
});

it.each(["unused-cell", "child"])("rejects unsupported conditions reached through %s", name => {
  expect(() => readOdfStyles([root()], () => {}).resolve(name))
    .toThrow("more than two ODF number-format conditions");
});

it("rejects unsupported conditions in the default cell style", () => {
  expect(() => readOdfStyles([root('<style:default-style style:family="table-cell" style:data-style-name="unused"/>')], () => {}))
    .toThrow("more than two ODF number-format conditions");
});

it("charges lazily compiled sections before allocating number formats", () => {
  const styles = readOdfStyles([root()], n => {
    if ((n ?? 1) > 1) throw new Error("budget exceeded");
  });
  expect(() => styles.resolve("cell")).toThrow("budget exceeded");
});
