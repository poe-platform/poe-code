import { pdftotextCommands } from "safe-bash-command-pdftotext";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import assert from "node:assert/strict";
import { test } from "node:test";
import {
  PdfDocument,
  cosArray,
  cosNumber,
  cosDict,
  cosName,
  cosStream,
  dictGet,
  dictSet
} from "@poe-code/pdf-ast";
import { SaxesParser } from "saxes";
import { RustWasmBash } from "./index.js";

function input(rotation = 0, shifted = false) {
  const doc = PdfDocument.create();
  doc.addPage([80, 40]).drawText("Unselected", { x: 5, y: 20, size: 8 });
  const page = doc.addPage([200, 200]);
  page.setRotation(rotation);
  const x = shifted ? 30 : 0,
    y = shifted ? 40 : 0;
  if (shifted)
    dictSet(page.pageDict, "MediaBox", cosArray([x, y, x + 200, y + 200].map((n) => cosNumber(n))));
  dictSet(page.pageDict, "CropBox", cosArray([x, y, x + 200, y + 120].map((n) => cosNumber(n))));
  page.drawText("BodyInsideCropBox", { x: x + 20, y: y + 60, size: 12 });
  page.drawText("BleedOutsideCropBox", { x: x + 20, y: y + 170, size: 12 });
  return doc.save();
}
async function run(runtime, pdf, flags) {
  const memory = runtime === "TypeScript" ? createMemoryFuseFileSystem() : undefined;
  const shell = memory
    ? new RustWasmBash({ fs: memory, forceNative: true }).use(pdftotextCommands({ replace: true }))
    : new RustWasmBash({ cwd: "/", forceNative: true });
  const fs = memory ?? shell.fs;
  try {
    await writeFuseFile(fs, "/in.pdf", pdf);
    const result = await shell.exec(`pdftotext -f 2 -l 2 ${flags} /in.pdf -`);
    if (runtime === "Rust") assert.equal(shell._companion, null);
    return result;
  } finally {
    await shell.dispose();
  }
}
function boxes(xml) {
  const rows = [],
    parser = new SaxesParser();
  let text = "";
  parser.on("opentag", (node) => {
    if (["page", "block", "line", "word"].includes(node.name))
      rows.push({ tag: node.name, ...node.attributes });
    if (node.name === "word") text = "";
  });
  parser.on("text", (value) => {
    text += value;
  });
  parser.on("closetag", (node) => {
    if (node.name === "word") rows.at(-1).text = text;
  });
  parser.write(xml).close();
  return rows;
}
for (const runtime of ["TypeScript", "Rust"]) {
  test(
    `${runtime} text geometry uses actual font metrics and crops words`,
    { skip: !WebAssembly.Suspending },
    async () => {
      const pdf = input();
      for (const flags of ["-bbox -cropbox", "-bbox-layout -cropbox", "-bbox -cropbox -r 144"]) {
        const result = await run(runtime, pdf, flags);
        assert.equal(result.exitCode, 0, result.stderr);
        const rows = boxes(result.stdout);
        assert.deepEqual(rows[0], { tag: "page", width: "200.000000", height: "120.000000" });
        const words = rows.filter((row) => row.tag === "word");
        assert.equal(words.length, 1);
        assert.equal(words[0].text, "BodyInsideCropBox");
        const scale = flags.includes("144") ? 2 : 1;
        for (const [key, value] of Object.entries({
          xMin: 20,
          yMin: 51.384,
          xMax: 126.044,
          yMax: 62.484
        }))
          assert.ok(
            Math.abs(Number(words[0][key]) - value * scale) < 1e-5,
            `${key}: ${words[0][key]}`
          );
        for (const row of rows.filter((row) => ["line", "block"].includes(row.tag)))
          for (const key of ["xMin", "yMin", "xMax", "yMax"]) assert.equal(row[key], words[0][key]);
      }
      const tsv = await run(runtime, pdf, "-tsv -cropbox");
      assert.equal(tsv.exitCode, 0, tsv.stderr);
      assert.match(
        tsv.stdout,
        /5\t2\t0\t0\t0\t0\t20.00\t51.38\t106.04\t11.10\t100\tBodyInsideCropBox\n/
      );
      assert.ok(!tsv.stdout.includes("Bleed"));
      const crop = await run(runtime, pdf, "-x 0 -y 100 -W 200 -H 100");
      assert.equal(crop.exitCode, 0, crop.stderr);
      assert.equal(crop.stdout, "BodyInsideCropBox\n\n\f");
      const ordinary = await run(runtime, pdf, "-cropbox");
      assert.match(ordinary.stdout, /BleedOutsideCropBox/);
    }
  );
}

test(
  "TypeScript and Rust text geometry preserve page rotation and shifted CropBox",
  { skip: !WebAssembly.Suspending },
  async () => {
    // Poppler 24.02 reports word bounds after rotating the displayed page.
    for (const [rotation, bounds] of [
      [0, ["20.000000", "51.384000", "126.044000", "62.484000"]],
      [90, ["57.516000", "20.000000", "68.616000", "126.044000"]],
      [180, ["73.956000", "57.516000", "180.000000", "68.616000"]],
      [270, ["51.384000", "73.956000", "62.484000", "180.000000"]]
    ])
      for (const flags of [
        "-bbox -cropbox",
        "-bbox-layout -cropbox",
        "-tsv -cropbox",
        "-raw -bbox -cropbox",
        "-raw -tsv -cropbox"
      ]) {
        const pdf = input(rotation, true);
        const expected = await run("TypeScript", pdf, flags);
        for (const runtime of ["TypeScript", "Rust"]) {
          const actual = runtime === "TypeScript" ? expected : await run(runtime, pdf, flags);
          assert.equal(actual.exitCode, 0, actual.stderr);
          if (flags.includes("bbox")) {
            const rows = boxes(actual.stdout),
              words = rows.filter((row) => row.tag === "word");
            assert.equal(words.length, 1);
            assert.equal(words[0].text, "BodyInsideCropBox");
            assert.deepEqual(
              [words[0].xMin, words[0].yMin, words[0].xMax, words[0].yMax],
              bounds
            );
            if (runtime === "Rust")
              assert.deepEqual(rows, boxes(expected.stdout));
          } else {
            if (flags.includes("raw")) assert.ok(!actual.stdout.includes("###FLOW###"));
            if (runtime === "Rust")
              assert.equal(actual.stdout, expected.stdout);
          }
        }
      }
  }
);

function wordsPdf(kind) {
  const doc = PdfDocument.create();
  doc.addPage([80, 40]);
  const page = doc.addPage([200, 200]);
  const font = doc.cos.allocateObject(
    cosDict({
      Type: cosName("Font"),
      Subtype: cosName("Type1"),
      BaseFont: cosName(kind === "courier" ? "Courier" : "Helvetica"),
      ...(kind === "descriptor"
        ? { FontDescriptor: cosDict({ Ascent: cosNumber(850), Descent: cosNumber(-150) }) }
        : {})
    })
  );
  dictSet(page.pageDict, "Resources", cosDict({ Font: cosDict({ F1: font }) }));
  if (kind === "columns")
    page.setRawContentStream(
      "BT /F1 10 Tf 1 0 0 1 150 150 Tm (R1) Tj 1 0 0 1 20 150 Tm (L1) Tj 1 0 0 1 150 135 Tm (R2) Tj 1 0 0 1 20 135 Tm (L2) Tj ET"
    );
  else if (kind === "spacing")
    page.setRawContentStream("BT /F1 12 Tf 1 0 0 1 20 130 Tm 4 Tc (ABC) Tj ET");
  else if (kind === "inherited") {
    dictSet(
      doc.cos.resolveDict(dictGet(page.pageDict, "Parent")),
      "CropBox",
      cosArray([10, 30, 170, 160].map((n) => cosNumber(n)))
    );
    page.setRawContentStream("BT /F1 12 Tf 20 130 Td (Alpha Beta) Tj 0 -16 Td (Gamma Delta) Tj ET");
  } else if (kind === "diagonal")
    page.setRawContentStream(
      "BT /F1 12 Tf 1 0 0 1 20 130 Tm (Axis) Tj 0.8 0.6 -0.6 0.8 20 60 Tm (Diagonal) Tj ET"
    );
  else
    page.setRawContentStream("BT /F1 12 Tf 20 130 Td (Alpha Beta) Tj 0 -16 Td (Gamma Delta) Tj ET");
  return doc.save();
}
for (const kind of [
  "words",
  "courier",
  "descriptor",
  "columns",
  "spacing",
  "inherited",
  "diagonal"
])
  test(
    `TypeScript and Rust text geometry retain ${kind} word and enclosing bounds`,
    { skip: !WebAssembly.Suspending },
    async () => {
      const pdf = wordsPdf(kind);
      for (const flags of [
        "-bbox-layout",
        "-tsv",
        "-bbox -cropbox",
        "-bbox-layout -x 0 -W 55",
        "-tsv -r 144 -x 0 -W 110",
        "-bbox -nodiag",
        "-raw -bbox"
      ]) {
        if (kind === "columns" && flags === "-raw -bbox") {
          // Current source preserves separate whole words in draw order. The
          // installed command still joins backward moves into R1L1 and R2L2.
          const actual = await run("Rust", pdf, flags);
          assert.equal(actual.exitCode, 0, actual.stderr);
          assert.equal(actual.stderr, "");
          assert.deepEqual(boxes(actual.stdout), [
            { tag: "page", width: "200.000000", height: "200.000000" },
            ...[
              ["R1", "150.000000", "42.820000", "162.780000", "52.070000"],
              ["L1", "20.000000", "42.820000", "31.120000", "52.070000"],
              ["R2", "150.000000", "57.820000", "162.780000", "67.070000"],
              ["L2", "20.000000", "57.820000", "31.120000", "67.070000"]
            ].map(([text, xMin, yMin, xMax, yMax]) => ({ tag: "word", text, xMin, yMin, xMax, yMax }))
          ], `${kind}: ${flags}`);
          continue;
        }
        const expected = await run("TypeScript", pdf, flags);
        for (const runtime of ["TypeScript", "Rust"]) {
          const actual = runtime === "TypeScript" ? expected : await run(runtime, pdf, flags);
          assert.equal(actual.exitCode, 0, actual.stderr);
          if (runtime === "Rust") {
            assert.equal(actual.stderr, expected.stderr);
            if (flags.includes("bbox"))
              assert.deepEqual(boxes(actual.stdout), boxes(expected.stdout), `${kind}: ${flags}`);
            else assert.equal(actual.stdout, expected.stdout, `${kind}: ${flags}`);
          } else if (kind === "descriptor" && !flags.includes("-r")) {
            const word = flags.includes("bbox")
              ? boxes(actual.stdout).find((row) => row.tag === "word")
              : null;
            if (word) {
              assert.equal(word.yMin, "59.800000");
              assert.equal(word.yMax, "71.800000");
            }
          }
          if (kind === "words" && flags.includes("-W")) {
            assert.ok(!actual.stdout.includes("Beta"));
            assert.ok(!actual.stdout.includes("Delta"));
          }
        }
      }
    }
  );

for (const runtime of ["TypeScript", "Rust"])
  test(
    `${runtime} text geometry validates input, limits and output publication`,
    { skip: !WebAssembly.Suspending },
    async () => {
      const memory = runtime === "TypeScript" ? createMemoryFuseFileSystem() : undefined;
      const shell = memory
        ? new RustWasmBash({ fs: memory, forceNative: true }).use(pdftotextCommands({ replace: true }))
        : new RustWasmBash({ cwd: "/", forceNative: true });
      const fs = memory ?? shell.fs;
      try {
        await writeFuseFile(fs, "/in.pdf", input());
        await writeFuseFile(fs, "/out.html", new TextEncoder().encode("keep"));
        for (const flags of ["-r NaN", "-r Infinity", "-x NaN", "-W Infinity", "-f 3"]) {
          const result = await shell.exec(`pdftotext -bbox ${flags} /in.pdf /out.html`);
          assert.notEqual(result.exitCode, 0);
          assert.notEqual(result.stderr, "");
          assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/out.html")), "keep");
        }
        const write = await shell.exec("pdftotext -bbox /in.pdf /missing/out.html");
        assert.notEqual(write.exitCode, 0);
        assert.notEqual(write.stderr, "");
        try {
          const limit = await shell.exec("pdftotext -bbox /in.pdf /out.html", {
            limits: { maxOutputBytes: 64 }
          });
          assert.notEqual(limit.exitCode, 0);
        } catch (error) {
          assert.equal(error.name, "ShellLimitError");
        }
        assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/out.html")), "keep");
        const full = await shell.exec("pdftotext -bbox /in.pdf -");
        assert.equal(full.exitCode, 0, full.stderr);
        try {
          const wrappedLimit = await shell.exec("pdftotext -bbox /in.pdf /out.html", {
            limits: { maxOutputBytes: new TextEncoder().encode(full.stdout).length - 1 }
          });
          assert.notEqual(wrappedLimit.exitCode, 0);
        } catch (error) {
          assert.equal(error.name, "ShellLimitError");
        }
        assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/out.html")), "keep");
        await writeFuseFile(fs,
          "/bad.pdf",
          new TextEncoder().encode("%PDF-1.7\n1 0 obj << /Type /Catalog >> endobj\n")
        );
        const malformed = await shell.exec("pdftotext -bbox /bad.pdf /out.html");
        assert.notEqual(malformed.exitCode, 0);
        assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/out.html")), "keep");
        if (runtime === "Rust") assert.equal(shell._companion, null);
      } finally {
        await shell.dispose();
      }
    }
  );

for (const runtime of ["TypeScript", "Rust"])
  test(
    `${runtime} text geometry handles a Unicode CMap explicitly`,
    { skip: !WebAssembly.Suspending },
    async () => {
      const doc = PdfDocument.create();
      doc.addPage([80, 40]);
      const page = doc.addPage([200, 200]);
      const cmap = doc.cos.allocateObject(
        cosStream(
          new TextEncoder().encode(
            "begincmap 1 begincodespacerange <00> <FF> endcodespacerange 1 beginbfchar <41> <03A9> endbfchar endcmap"
          )
        )
      );
      const font = doc.cos.allocateObject(
        cosDict({
          Type: cosName("Font"),
          Subtype: cosName("Type1"),
          BaseFont: cosName("Helvetica"),
          ToUnicode: cmap
        })
      );
      dictSet(page.pageDict, "Resources", cosDict({ Font: cosDict({ F1: font }) }));
      page.setRawContentStream("BT /F1 12 Tf 20 100 Td (A) Tj ET");
      const result = await run(runtime, doc.save(), "-bbox");
      assert.equal(result.exitCode, 0, result.stderr);
      assert.equal(boxes(result.stdout).find((row) => row.tag === "word").text, "Ω");
    }
  );

test(
  "Rust cropped text preserves recorded logical, raw and layout formatting",
  { skip: !WebAssembly.Suspending },
  async () => {
    // Recorded against current TypeScript source and Poppler 24.02.0 with
    // -f 2 -l 2 -H 200 and explicit -W 55 (cropped) or -W 200 (full page).
    // Keep our omitted-dimension flags below: Poppler's defaults differ.
    // Raw keeps draw order and omits Poppler's final newline before formfeed;
    // logical ends in \n\n\f and layout in \n\f. Diagonal logical/layout grouping
    // follows the source contract, not Poppler's different spatial grouping.
    for (const [kind, logical, raw, layout, fullLayout, fullRaw] of [
      ["words", "Alpha B\nGamm\n\n\f", "Alpha B\nGamm\f", "Alpha B\nGamm\n\f",
        "Alpha Beta\nGamma Delta\n\f", "Alpha Beta\nGamma Delta\f"],
      ["columns", "L1\nL2\n\n\f", "L1\nL2\f", "L1\nL2\n\f",
        "L1   R1\nL2   R2\n\f", "R1\nL1\nR2\nL2\f"],
      ["spacing", "ABC\n\n\f", "A B C\f", "ABC\n\f", "ABC\n\f", "A B C\f"],
      ["diagonal", "Axis\n\nDi\n\nag\n\non\n\na\n\n\f", "Axis\nDiagona\f",
        "Axis\n\n\n       a\n     on\n ag\nDi\n\f",
        "Axis\n\n\n       al\n     on\n ag\nDi\n\f", "Axis\nDiagonal\f"]
    ]) {
      const pdf = wordsPdf(kind);
      // -eol dos applies to extracted text; the complete HTML wrapper uses LF.
      const html = '<!DOCTYPE html PUBLIC "-//W3C//DTD XHTML 1.0 Transitional//EN" "http://www.w3.org/TR/xhtml1/DTD/xhtml1-transitional.dtd"><html xmlns="http://www.w3.org/1999/xhtml">\n'
        + '<head>\n<title></title>\n<meta name="Producer" content="@poe-code/pdf-ast"/>\n</head>\n<body>\n<pre>\n'
        + logical.replaceAll("\n", "\r\n") + '</pre>\n</body>\n</html>\n';
      for (const [flags, expected] of [
        ["-x 0 -W 55", logical],
        ["-raw -x 0 -W 55", raw],
        ["-layout -x 0 -W 55", layout],
        ["-layout -x 0", fullLayout],
        ["-raw -layout -x 0", fullRaw],
        ["-x 0 -W 55 -htmlmeta -eol dos", html]
      ]) {
        const actual = await run("Rust", pdf, flags);
        assert.equal(actual.exitCode, 0, actual.stderr);
        assert.equal(actual.stderr, "", `${kind}: ${flags}`);
        assert.equal(actual.stdout, expected, `${kind}: ${flags}`);
      }
    }
  }
);

for (const runtime of ["TypeScript", "Rust"])
  test(
    `${runtime} text geometry handles StandardEncoding ligatures explicitly`,
    { skip: !WebAssembly.Suspending },
    async () => {
      const doc = PdfDocument.create();
      doc.addPage([80, 40]);
      const page = doc.addPage([200, 200]);
      const font = doc.cos.allocateObject(
        cosDict({
          Type: cosName("Font"),
          Subtype: cosName("Type1"),
          BaseFont: cosName("Helvetica"),
          Encoding: cosName("StandardEncoding")
        })
      );
      dictSet(page.pageDict, "Resources", cosDict({ Font: cosDict({ F1: font }) }));
      page.setRawContentStream("BT /F1 12 Tf 20 100 Td <AE> Tj ET");
      const result = await run(runtime, doc.save(), "-bbox");
      if (runtime === "TypeScript") {
        assert.equal(result.exitCode, 0, result.stderr);
        assert.equal(boxes(result.stdout).find((row) => row.tag === "word").text, "fi");
      } else {
        assert.notEqual(result.exitCode, 0);
        assert.equal(result.stdout, "");
        assert.match(result.stderr, /unsupported font encoding/);
      }
    }
  );

for (const [name, content, expected] of [
  ["backward Tm", "200 60 Tm (ALPHA) Tj 1 0 0 1 20 60 Tm (BRAVO) Tj", "ALPHA\nBRAVO"],
  ["backward BT", "200 60 Tm (ALPHA) Tj ET BT /F1 10 Tf 1 0 0 1 20 60 Tm (BRAVO) Tj", "ALPHA\nBRAVO"],
  ["forward gap", "20 60 Tm (ALPHA) Tj 1 0 0 1 200 60 Tm (BRAVO) Tj", "ALPHA BRAVO"],
  ["adjacent Tj", "20 60 Tm (ALPHA) Tj (BRAVO) Tj", "ALPHABRAVO"],
  ["contiguous Tm", "20 60 Tm (ALPHA) Tj 1 0 0 1 50 60 Tm (BRAVO) Tj", "ALPHABRAVO"],
  ["negative kerning", "20 60 Tm [(ALPHA) 50 (BRAVO)] TJ", "ALPHABRAVO"],
  ["next baseline", "20 60 Tm (ALPHA) Tj 1 0 0 1 20 40 Tm (BRAVO) Tj", "ALPHA\nBRAVO"]
]) test(`Rust raw text preserves draw boundaries: ${name}`, { skip: !WebAssembly.Suspending }, async () => {
  const doc = PdfDocument.create();
  const page = doc.addPage([300, 100]);
  page.drawText("", { x: 20, y: 60, size: 10, font: "Courier" });
  page.setRawContentStream(`BT /F1 10 Tf 1 0 0 1 ${content} ET`);
  const pdf = doc.save();
  const shell = new RustWasmBash({ cwd: "/", forceNative: true });
  try {
    await writeFuseFile(shell.fs, "/in.pdf", pdf);
    for (const [eol, separator] of [["unix", "\n"], ["dos", "\r\n"], ["mac", "\r"]]) {
      const result = await shell.exec(`pdftotext -raw -eol ${eol} /in.pdf -`);
      assert.equal(result.exitCode, 0, result.stderr);
      assert.equal(result.stderr, "");
      assert.equal(result.stdout, expected.replaceAll("\n", separator) + "\f", eol);
    }
    if (name.startsWith("backward")) {
      const result = await shell.exec("pdftotext -layout /in.pdf -");
      assert.equal(result.exitCode, 0, result.stderr);
      assert.equal(result.stdout, "BRAVO   ALPHA\n\f");
    }
    assert.equal(shell._companion, null);
    assert.deepEqual(await readFuseFile(shell.fs, "/in.pdf"), pdf);
  } finally {
    await shell.dispose();
  }
});
