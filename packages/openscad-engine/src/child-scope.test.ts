import { expect, test } from "vitest";
import { evaluateScad } from "./evaluate.js";

// Echoes recorded with OpenSCAD 2026.11-RC1.
test("evaluates forwarded children with current special variables and lexical ownership", async () => {
  const result = await evaluateScad(`
    $value=1;
    module pass(){ $value=2; children(); }
    pass()echo($value);
    module outer(){ $value=3; pass()children(); }
    outer()echo($value);
    module inner(){ children(); }
    module nested(){ $value=4; inner()children(); }
    nested()echo($value);
  `);
  expect(result.echoes.map(echo => echo.text)).toEqual(["ECHO: 2", "ECHO: 2", "ECHO: 4"]);
  expect(result.diagnostics).toEqual([]);
});

test("keeps child count and ordinary variables in the children's lexical scope", async () => {
  const result = await evaluateScad(`
    v=9;
    function count()=$children;
    module a(){ echo("a",$children,count()); b()children(); }
    module b(v=5){ echo("b",$children); children(); }
    a(){ echo("child",$children,v); cube(1); }
  `);
  expect(result.echoes.map(echo => echo.text)).toEqual(['ECHO: "a", 2, undef', 'ECHO: "b", 1', 'ECHO: "child", undef, 9']);
  expect(result.diagnostics.map(diagnostic => diagnostic.message)).toEqual(['Ignoring unknown variable "$children"', 'Ignoring unknown variable "$children"']);
});
