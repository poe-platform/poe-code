import { writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import assert from "node:assert/strict";
import test from "node:test";
import { RustWasmBash } from "./index.js";

test("financial and probability XLSX caches retain exact JavaScript values through Wasm", {skip: !WebAssembly.Suspending}, async () => {
  // Values from the public-command financial fixtures, including the four
  // cumulative-interest cases affected by native Darwin's host math.
  const cases = [
    ["CUMIPMT(0.01,12,2.5,1,12,0)", "-0.16546366035025117"],
    ["CUMIPMT(0.01,12,1000,1,12,1)", "-55.62917241594107"],
    ["CUMIPMT(0.005,360,250000,1,360,0)", "-289595.4726374773"],
    ["CUMIPMT(0.005,360,250000,1,360,1)", "-286910.9180472408"],
    ["RATE(12,-100,1000)", "0.02922854076913368"],
    ["EFFECT(.05,2)", "0.050625"],
    ["XIRR({-1000,1100},{0,365},1)", "0.09999999999999999"],
    ["PRICE(36526,36892,.05,97,100,2.9)", "0.0923375165799408"],
    // CSV uses the legacy function name for HYPGEOM.DIST.
    ["HYPGEOMDIST(99,121,120,156,TRUE)", "0.9975588993602891"],
    ["HYPGEOMDIST(8,11,34,164,TRUE)", "0.9999888627378791"],
    ["HYPGEOMDIST(48,92,129,340,TRUE)", "0.9996514427874058"],
  ];
  const shell = new RustWasmBash({cwd: "/", forceNative: true});
  try {
    await writeFuseFile(shell.fs, "/loans.csv", Buffer.from(cases.map(([formula]) => `"=${formula}"\n`).join("")));
    const converted = await shell.exec("soffice --convert-to xlsx --outdir /output /loans.csv");
    assert.equal(converted.exitCode, 0, converted.stderr);
    const xml = await shell.exec("unzip -p /output/loans.xlsx xl/worksheets/sheet1.xml");
    assert.equal(xml.exitCode, 0, xml.stderr);
    for (const [index, [formula, value]] of cases.entries()) {
      assert.ok(xml.stdout.includes(`<c r="A${index + 1}" t="n"><f>${formula}</f><v>${value}</v></c>`), `${formula}: ${xml.stdout}`);
    }
    assert.equal(shell._companion, null);
  } finally {
    await shell.dispose();
  }
});
