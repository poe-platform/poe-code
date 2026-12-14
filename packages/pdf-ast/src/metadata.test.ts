import { describe, expect, expectTypeOf, it } from "vitest";
import { PdfDocument } from "./index.js";

describe("metadata keywords", () => {
  it("accepts strings, mutable arrays, and readonly arrays with identical saved metadata", () => {
    const mutable = ["alpha", "世界", "comma, inside"];
    const readonly: readonly string[] = mutable;
    for (const keywords of [mutable.join(", "), mutable, readonly]) {
      const doc = PdfDocument.create();
      doc.addPage();
      doc.setMetadata({ title: "Keywords", keywords });
      const direct = PdfDocument.create();
      direct.addPage();
      direct.setTitle("Keywords");
      direct.setKeywords(keywords);
      expect(doc.save()).toEqual(direct.save());
      const metadata = PdfDocument.load(doc.save()).getMetadata();
      expect(metadata.title).toBe("Keywords");
      expect(metadata.keywords).toBe("alpha, 世界, comma, inside");
      expectTypeOf(metadata.keywords).toEqualTypeOf<string | undefined>();
    }
  });

  it("preserves metadata property types", () => {
    type Input = Parameters<PdfDocument["setMetadata"]>[0];
    expectTypeOf<{ keywords: number }>().not.toExtend<Input>();
    expectTypeOf<{ keywords: number[] }>().not.toExtend<Input>();
    expectTypeOf<{ keywords: readonly (string | number)[] }>().not.toExtend<Input>();
    expectTypeOf<Omit<Input, "keywords">>().toEqualTypeOf<
      Omit<ReturnType<PdfDocument["getMetadata"]>, "keywords">
    >();
  });
});
