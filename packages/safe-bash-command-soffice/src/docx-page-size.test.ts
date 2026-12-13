import assert from "node:assert/strict";
import { it } from "node:test";
import { docxPageDimension } from "./docx-page-size.js";

it("imports dimensions near standard paper edges in integer twips", () => {
  // Writer's DOCX importer applies PaperInfo::sloppyFitPageDimension to each edge.
  // These heights are near the C8 envelope's 57mm edge, independent of width.
  for (const height of [161, 162, 162.05]) assert.equal(docxPageDimension(String(height * 20), 792), 161.55);
  for (const height of [160, 163, 164, 154, 155, 156, 156.05, 157, 158])
    assert.equal(docxPageDimension(String(height * 20), 792), height);
  assert.equal(docxPageDimension("12240", 0), 612);
  assert.equal(docxPageDimension("15840", 0), 792);
  assert.equal(docxPageDimension(undefined, 792), 792);
});
