import { expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { createHash } from "node:crypto";
import { unzipSync, zipSync } from "fflate";
// @ts-expect-error The build helper has no public TypeScript API.
import { compactBabelWheel } from "../scripts/compact-babel.mjs";

const python = readFileSync(createRequire(import.meta.url).resolve("@antonz/python-wasi/dist/python.wasm"));

it("removes unused pickle memo entries while retaining shared objects, modules, licenses and accurate wheel records", async () => {
  const original = Buffer.from("80027d71002858040000006e616d6571015807000000456e676c6973687102580600000073686172656471035d7104285d7105580400000073616d65710661680565752e", "hex");
  const compact = Buffer.from("80027d2858040000006e616d655807000000456e676c69736858060000007368617265645d285d7100580400000073616d6561680065752e", "hex");
  const files = {
    "babel/locale-data/en.dat": original,
    "babel/global.dat": original,
    "babel/__init__.py": Buffer.from("# unchanged Python module"),
    "babel-2.18.0.dist-info/LICENSE": Buffer.from("License fixture"),
    "babel-2.18.0.dist-info/RECORD": Buffer.from("babel/locale-data/en.dat,old,63\nbabel/global.dat,old,63\nbabel/__init__.py,unchanged,25\nbabel-2.18.0.dist-info/LICENSE,unchanged,15\nbabel-2.18.0.dist-info/RECORD,,\n")
  };
  const wheel = zipSync(files);
  const result = unzipSync(await compactBabelWheel(wheel, python));
  expect(Object.keys(result)).toEqual(Object.keys(files));
  expect(Buffer.from(result["babel/locale-data/en.dat"]!)).toEqual(compact);
  expect(Buffer.from(result["babel/global.dat"]!)).toEqual(compact);
  expect(Buffer.from(result["babel/__init__.py"]!)).toEqual(files["babel/__init__.py"]);
  expect(Buffer.from(result["babel-2.18.0.dist-info/LICENSE"]!)).toEqual(files["babel-2.18.0.dist-info/LICENSE"]);
  const rows = Buffer.from(result["babel-2.18.0.dist-info/RECORD"]!).toString().trimEnd().split("\n");
  const hash = createHash("sha256").update(compact).digest("base64url");
  expect(rows.slice(0, 2)).toEqual([`babel/locale-data/en.dat,sha256=${hash},${compact.length}`, `babel/global.dat,sha256=${hash},${compact.length}`]);
  expect(rows.slice(2)).toEqual(files["babel-2.18.0.dist-info/RECORD"].toString().trimEnd().split("\n").slice(2));
  expect(Buffer.from(unzipSync(wheel)["babel/global.dat"]!)).toEqual(original);
});

it("fails the build when a locale pickle is invalid", async () => {
  await expect(compactBabelWheel(zipSync({ "babel/global.dat": Buffer.from("invalid pickle") }), python)).rejects.toThrow("Cannot compact Babel wheel");
});
