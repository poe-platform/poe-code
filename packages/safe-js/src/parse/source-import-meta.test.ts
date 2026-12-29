import {expect, it} from "vitest";
import {parseExecutableModule} from "./parser.js";
import {parseSourceModule} from "./source-module.js";
import {run} from "../run.js";

it("permits ordinary import.meta property writes only in the source-module path", async () => {
  const body = "import.meta.value=1; import.meta.value++; for(import.meta.value of [3]) {}";
  expect(() => parseExecutableModule(body)).toThrow("import.meta assignment");
  expect(await run(`${body} export const value=import.meta.value;`, {sourceType: "module"}))
    .toMatchObject({ok: true, returnValue: {value: 3}});
});

it.each(["import.meta=1", "import.meta++", "for(import.meta of []) {}"])(
  "still rejects assigning to the meta-property itself: %s", source => {
    expect(() => parseSourceModule(source, "entry")).toThrow(SyntaxError);
  }
);

it.each([
  "try { IMPORT; } catch {} finally {}",
  "try {} catch { IMPORT; } finally {}",
  "try {} finally { IMPORT; }",
  "if (true) { IMPORT; } else { import.meta.second = 2; }",
  "for (let value = (IMPORT);; ) {}",
  "for (; (IMPORT); ) {}",
  "for (;; (IMPORT)) {}",
  "while (IMPORT) {}",
  "do { IMPORT; } while (false)",
  "const value = {item: (IMPORT)};",
  "const value = [...(IMPORT)];",
  "const value = { ...(IMPORT) };",
  "call(IMPORT, import.meta.second = 2);",
  "(IMPORT)(import.meta.second = 2);",
  "const value = `x${IMPORT}`;",
  "const value = () => { IMPORT; };",
  "import(IMPORT);"
])("preserves the first import.meta assignment diagnostic: %s", template => {
  const source = template.replace("IMPORT", "import.meta.first = 1");
  expect(() => parseExecutableModule(source)).toThrow(
    `Disallowed syntax 'import.meta assignment' at line 1, column ${source.indexOf("import.meta.first") + 1}.`
  );
});
