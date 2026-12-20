import assert from "node:assert/strict";
import {it} from "node:test";
import {PdfDocument} from "@poe-code/pdf-ast";
import {createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, createStoredZipArchive, runSofficeCliSync} from "./index.js";

// Recorded @matbee/libreoffice-converter 2.7.2, LibreOfficeDev 24.8.8 WASM.
// Wrapper b72a3d584bc28c5111afafcf25def7a24fb5fcb0. Origins are top-down points;
// no live reference tool runs in tests. These include real AV, WA and To pairs.
const reference = [
  {"family": "Calibri", "mode": "plain", "text": "ABCDABCDABCD", "font": "Carlito-Regular", "y": 95.299988, "x": [72.099998, 85.972, 99.003998, 111.795998, 126.195999, 140.067993, 153.099991, 165.891998, 180.315994, 194.187988, 207.219986, 220.011993]},
  {"family": "Calibri", "mode": "single", "text": "AB CD AB CD", "font": "Carlito-Regular", "y": 95.299988, "x": [72.099998, 85.972, 99.003998, 104.428001, 117.220001, 131.979996, 137.403992, 151.275986, 164.307983, 169.731979, 182.523987]},
  {"family": "Calibri", "mode": "double", "text": "AB  CD AB  CD", "font": "Carlito-Regular", "y": 95.299988, "x": [72.099998, 85.972, 99.003998, 104.428001, 109.852005, 122.644005, 137.404007, 142.828003, 156.699997, 169.731995, 175.155991, 180.579987, 193.371994]},
  {"family": "Calibri", "mode": "split", "text": "AB  CD AB  CD", "font": "Carlito-Regular", "y": 95.299988, "x": [72.099998, 85.972, 99.003998, 104.428001, 109.852005, 122.644005, 137.404007, 142.828003, 156.699997, 169.731995, 175.155991, 180.579987, 193.371994]},
  {"family": "Arial", "mode": "plain", "text": "ABCDABCDABCD", "font": "LiberationSans", "y": 94.549988, "x": [72.099998, 88.084, 104.068001, 121.396004, 138.723999, 154.707993, 170.691986, 188.019989, 205.347992, 221.331985, 237.315979, 254.643982]},
  {"family": "Arial", "mode": "single", "text": "AB CD AB CD", "font": "LiberationSans", "y": 94.549988, "x": [72.099998, 88.084, 104.068001, 110.716003, 128.044006, 145.372009, 150.723999, 166.707993, 182.691986, 189.339981, 206.667984]},
  {"family": "Arial", "mode": "double", "text": "AB  CD AB  CD", "font": "LiberationSans", "y": 94.549988, "x": [72.099998, 88.084, 104.068001, 110.716003, 117.364006, 134.692001, 152.020004, 157.371994, 173.355988, 189.339981, 195.987976, 202.635971, 219.963974]},
  {"family": "Arial", "mode": "split", "text": "AB  CD AB  CD", "font": "LiberationSans", "y": 94.549988, "x": [72.099998, 88.084, 104.068001, 110.716003, 117.364006, 134.692001, 152.020004, 157.371994, 173.355988, 189.339981, 195.987976, 202.635971, 219.963974]},
  {"family": "Calibri", "mode": "default", "text": "AVATAR WA To", "font": "Carlito-Regular", "y": 95.299988, "x": [72.099998, 84.940002, 97.420006, 109.444008, 119.26001, 133.132004, 146.139999, 151.563995, 171.819992, 185.691986, 191.115982, 200.691986]},
  {"family": "Calibri", "mode": "enabled", "text": "AVATAR WA To", "font": "Carlito-Regular", "y": 95.299988, "x": [72.099998, 84.940002, 97.420006, 109.444008, 119.26001, 133.132004, 146.139999, 151.563995, 171.819992, 185.691986, 191.115982, 200.691986]},
  {"family": "Calibri", "mode": "disabled", "text": "AVATAR WA To", "font": "Carlito-Regular", "y": 95.299988, "x": [72.099998, 85.972, 99.580002, 113.452003, 125.140007, 139.012009, 152.020004, 157.444, 178.779999, 192.651993, 198.075989, 209.763992]},
  {"family": "Calibri", "mode": "bold", "text": "AVATAR WA To", "font": "Carlito-Bold", "y": 95.299988, "x": [72.099998, 85.419998, 98.331993, 111.00399, 121.011986, 135.531982, 149.019989, 154.443985, 175.059982, 189.579987, 195.003983, 204.819992]},
  {"family": "Calibri", "mode": "italic", "text": "AVATAR WA To", "font": "Carlito-Italic", "y": 95.299988, "x": [72.099998, 84.267998, 96.844002, 108.772003, 118.708008, 132.580002, 145.587997, 151.011993, 171.291992, 185.163986, 190.587982, 200.259979]},
  {"family": "Arial", "mode": "default", "text": "AVATAR WA To", "font": "LiberationSans", "y": 94.549988, "x": [72.099998, 86.332001, 100.564003, 114.796005, 127.660004, 143.643997, 160.972, 167.619995, 189.388, 204.075989, 210.315979, 222.315979]},
  {"family": "Arial", "mode": "enabled", "text": "AVATAR WA To", "font": "LiberationSans", "y": 94.549988, "x": [72.099998, 86.332001, 100.564003, 114.796005, 127.660004, 143.643997, 160.972, 167.619995, 189.388, 204.075989, 210.315979, 222.315979]},
  {"family": "Arial", "mode": "disabled", "text": "AVATAR WA To", "font": "LiberationSans", "y": 94.549988, "x": [72.099998, 88.084, 104.068001, 120.052002, 134.692001, 150.675995, 168.003998, 174.651993, 197.283997, 213.26799, 219.915985, 234.555984]},
  {"family": "Arial", "mode": "bold", "text": "AVATAR WA To", "font": "LiberationSans-Bold", "y": 94.549988, "x": [72.099998, 87.652, 101.884003, 117.436005, 130.324005, 147.652008, 164.980011, 171.628006, 192.964005, 209.404007, 216.052002, 228.940002]},
  {"family": "Arial", "mode": "italic", "text": "AVATAR WA To", "font": "LiberationSans-Italic", "y": 94.549988, "x": [72.099998, 86.788002, 101.476006, 115.708008, 128.596008, 144.580002, 161.908005, 168.556, 190.779999, 205.899994, 212.547989, 225.003983]}
];

for (const route of ["sync", "command"] as const)
for (const sample of reference)
it(`matches recorded ${route} ${sample.family} ${sample.mode} body paint`, async () => {
  const properties = `<w:rFonts w:ascii="${sample.family}" w:hAnsi="${sample.family}"/><w:sz w:val="48"/>`
    + (sample.mode === "enabled" ? '<w:kern w:val="2"/>' : sample.mode === "disabled" ? '<w:kern w:val="0"/>'
      : sample.mode === "bold" ? "<w:b/>" : sample.mode === "italic" ? "<w:i/>" : "");
  const parts = sample.mode === "split" ? ["AB  ", "CD AB  CD"] : [sample.text];
  const runs = parts.map(text => `<w:r><w:rPr>${properties}</w:rPr><w:t xml:space="preserve">${text}</w:t></w:r>`).join("");
  const input = createStoredZipArchive({
    "word/document.xml": new TextEncoder().encode(`<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:p>${runs}</w:p><w:sectPr/></w:body></w:document>`)
  });
  const original = input.slice(), files = new Map([["/input.docx", input]]);
  const args = ["--headless", "--convert-to", "pdf", "--outdir", "/output", "/input.docx"];
  let output: Uint8Array;
  if (route === "sync") {
    const result = runSofficeCliSync(args, files);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.deepEqual(files.get("/input.docx"), original);
    assert.deepEqual([...files.keys()], ["/input.docx", "/output/input.pdf"]);
    output = files.get("/output/input.pdf")!;
  } else {
    const fs = createMemoryFuseFileSystem();
    try {
      await writeFuseFile(fs, "/input.docx", input);
      let stderr = "";
      const result = await createSofficeCommand().execute({
        command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args),
        signal: new AbortController().signal, stdin: toByteSource(""),
        stdout: {async write() {}},
        stderr: {async write(bytes: Uint8Array) {stderr += new TextDecoder().decode(bytes);}}
      });
      assert.equal(result.exitCode, 0, stderr);
      assert.deepEqual(await readFuseFile(fs, "/input.docx"), original);
      assert.deepEqual((await readFuseDirectory(fs, "/output")).map(entry => new TextDecoder().decode(entry.name)), ["input.pdf"]);
      output = await readFuseFile(fs, "/output/input.pdf");
    } finally {await fs.destroy();}
  }
  const pdf = PdfDocument.load(output);
  assert.equal(pdf.pageCount, 1);
  const page = pdf.getPage(0), glyphs = page.evaluateDisplayList().glyphs;
  assert.equal(page.width, 612);
  assert.equal(page.height, 792);
  assert.equal(glyphs.map(glyph => glyph.unicode).join(""), sample.text);
  assert.equal(glyphs.length, sample.x.length);
  for (const [index, glyph] of glyphs.entries()) {
    assert.equal(glyph.fontName, sample.font);
    assert.equal(glyph.fontSize, 24);
    assert.deepEqual([glyph.color.r, glyph.color.g, glyph.color.b], [0, 0, 0]);
    assert.ok(Math.abs(glyph.matrix[4] - sample.x[index]!) < 0.0001,
      `glyph ${index}: ${glyph.matrix[4]}, expected ${sample.x[index]}`);
    assert.ok(Math.abs(page.height - glyph.baselineY - sample.y) < 0.0001);
  }
});
