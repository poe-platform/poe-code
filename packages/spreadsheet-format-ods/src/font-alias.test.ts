import { expect, it } from "vitest";
import { parseXml } from "@poe-code/safe-fs/xml";
import { readOdfStyles } from "./odf.js";
import { createOdfTextReader } from "./odf-rich-text.js";

for (const alias of ["Arial1", "RenamedFace"]) it(`resolves ${alias} in default and inherited cell fonts without overriding explicit families or rich text`, () => {
  const root = (body: string) => parseXml(`<office:document
    xmlns:office="urn:oasis:names:tc:opendocument:xmlns:office:1.0"
    xmlns:style="urn:oasis:names:tc:opendocument:xmlns:style:1.0"
    xmlns:fo="urn:oasis:names:tc:opendocument:xmlns:xsl-fo-compatible:1.0"
    xmlns:svg="urn:oasis:names:tc:opendocument:xmlns:svg-compatible:1.0"
    xmlns:text="urn:oasis:names:tc:opendocument:xmlns:text:1.0">${body}</office:document>`);
  const definitions = root(`<office:font-face-decls>
    <style:font-face style:name="${alias}" svg:font-family="'Arial'"/>
    <style:font-face style:name="SerifFace" svg:font-family="'Liberation Serif'"/>
    </office:font-face-decls><office:styles>
    <style:default-style style:family="table-cell"><style:text-properties style:font-name="${alias}"/></style:default-style>
    <style:style style:name="parent" style:family="table-cell"><style:text-properties style:font-name="${alias}" fo:font-weight="bold"/></style:style>
    <style:style style:name="rich" style:family="text"><style:text-properties style:font-name="SerifFace"/></style:style>
    </office:styles>`);
  const content = root(`<office:automatic-styles>
    <style:style style:name="default" style:family="table-cell"/>
    <style:style style:name="child" style:family="table-cell" style:parent-style-name="parent"/>
    <style:style style:name="explicit" style:family="table-cell" style:parent-style-name="parent"><style:text-properties fo:font-family="Courier" style:font-name="${alias}"/></style:style>
    <style:style style:name="undeclared" style:family="table-cell"><style:text-properties style:font-name="Fallback"/></style:style>
    </office:automatic-styles><text:p>Plain <text:span text:style-name="rich">Serif</text:span></text:p>`);
  const roots = [definitions, content], styles = readOdfStyles(roots, () => {});
  for (const [name, family] of [["default", "Arial"], ["child", "Arial"], ["explicit", "Courier"], ["undeclared", "Fallback"]]) {
    expect(styles.resolve(name)?.style.gnumeric).toMatchObject({ children: expect.arrayContaining([
      expect.objectContaining({ name: "Font", text: family })
    ]) });
  }
  expect(styles.resolve("child")?.style.gnumeric).toMatchObject({ children: expect.arrayContaining([
    expect.objectContaining({ name: "Font", attributes: expect.arrayContaining([{ name: "Bold", namespace: "", value: "1" }]) })
  ]) });
  expect(createOdfTextReader(roots, () => {})(content)).toMatchObject({ value: "Plain Serif",
    richText: [{ start: 6, end: 11, attributes: { family: "Liberation Serif" } }] });
});
