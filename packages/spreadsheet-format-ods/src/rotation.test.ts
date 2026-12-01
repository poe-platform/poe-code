import { expect, it } from "vitest";
import { parseXml } from "@poe-code/safe-fs/xml";
import { readOdfStyles } from "./odf.js";

it.each([[270, -90], [-90, -90], [0, 0], [90, 90]])("imports rotation %s as %s while retaining the ODF style", (source, rotation) => {
  const root = parseXml(`<office:document xmlns:office="urn:oasis:names:tc:opendocument:xmlns:office:1.0"
    xmlns:style="urn:oasis:names:tc:opendocument:xmlns:style:1.0">
    <office:styles><style:style style:name="parent" style:family="table-cell">
      <style:table-cell-properties style:rotation-angle="${source}"/>
    </style:style><style:style style:name="child" style:family="table-cell" style:parent-style-name="parent"/>
    </office:styles></office:document>`);
  const styles = readOdfStyles([root], () => {});
  for (const name of ["parent", "child"]) expect(styles.resolve(name)?.style.gnumeric).toMatchObject({
    attributes: expect.arrayContaining([{ name: "Rotation", namespace: "", value: String(rotation) }])
  });
  expect(styles.resolve("parent")?.style.odf).toMatchObject({ children: expect.arrayContaining([
    expect.objectContaining({ attributes: expect.arrayContaining([
      expect.objectContaining({ name: "rotation-angle", value: String(source) })
    ]) })
  ]) });
});
