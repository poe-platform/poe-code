import { expect, it } from "vitest";
import { readPackage, assertPackageLinks } from "./assertions.js";
import { textFixture } from "./fixtures/text.js";

for (const strict of [false, true]) for (const kind of ["docx", "dotx"] as const)
it(`provisions the requested ${kind} package directly; strict=${strict}`, async () => {
  const parts = readPackage(await textFixture("<w:p/>", {}, strict, { kind }));
  assertPackageLinks(parts);
  expect(new TextDecoder().decode(parts.get("[Content_Types].xml"))).toContain(
    `wordprocessingml.${kind === "dotx" ? "template" : "document"}.main+xml`
  );
});
