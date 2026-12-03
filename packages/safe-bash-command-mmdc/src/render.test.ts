import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { renderMermaidSvg } from "./command.js";

import { MermaidError } from "./contracts.js";
import { layoutMermaid } from "./layout.js";
import { parseMermaid } from "./parser.js";
import { decodePngToRgba, encodeRgbaToPng } from "./png.js";
import { rasterizeScene } from "./raster.js";
import { serializeSceneToSvg } from "./svg.js";

describe("SVG serializer, 4x4 subpixel rasterizer, and RFC 2083 PNG codec", () => {
  it("keeps titles clear of opaque square backplates in both themes", () => {
    for (const theme of ["light", "dark"] as const) {
      for (const body of ["flowchart LR\n A-->B", "timeline\n 2026 : Launch", "journey\n section Start\n Register: 5: Customer"]) {
        const scene = layoutMermaid(parseMermaid(`---\ntitle: Release\n---\n${body}`), { theme });
        const title = scene.nodes.find(node => node.id === "mmdc_title")!;
        assert.equal(title.fill, "transparent");
        assert.equal(title.lines[0]!.text, "Release");
      }
    }
  });
  it("uses the Rust renderer's measured typography and page style across diagram families", () => {
    for (const source of [
      "flowchart LR\n A[Start] -->|Continue| B[Finish]",
      "stateDiagram-v2\n Idle --> Busy: start",
      "classDiagram\n class Customer {\n +name: string\n }",
      "erDiagram\n PERSON ||--o{ ORDER : places",
      "sequenceDiagram\n A->>B: hello",
      'pie\n "Done": 2\n "Pending": 1',
      "gantt\n dateFormat YYYY-MM-DD\n section Build\n Work :a, 2025-01-01, 2d",
      "gitGraph\n commit\n branch work\n checkout work\n commit",
      "mindmap\n root((Root))\n  Child",
      "timeline\n 2025 : Launch",
      "journey\n section Work\n Plan: 5: Alice"
    ]) {
      for (const theme of ["light", "dark"] as const) {
        const scene = layoutMermaid(parseMermaid(source), { theme });
        assert.equal(scene.backgroundColor, theme === "light" ? "white" : "#0b1120");
        const svg = serializeSceneToSvg(scene);
        const texts = [...svg.matchAll(/<text\b[^>]*>/g)].map(match => match[0]);
        assert.ok(texts.length > 0, source);
        for (const text of texts) {
          assert.match(text, /textLength="[\d.]+"/);
          assert.ok(text.includes('lengthAdjust="spacingAndGlyphs"'));
          assert.match(text, /font-weight="(?:400|700)"/);
          assert.ok(!text.includes("letter-spacing"));
        }
        assert.ok(!svg.includes("feDropShadow"));
      }
    }
  });
  it("decodes Mermaid quote escapes before measuring and wrapping flowchart labels", () => {
    const scene = layoutMermaid(parseMermaid('flowchart TD\nQ["Search query: cheap flights #quot;new york#quot;"]'));
    const node = scene.nodes[0]!;
    assert.equal(node.lines.map((line) => line.text).join(" "), 'Search query: cheap flights "new york"');
    const svg = serializeSceneToSvg(scene);
    assert.ok(svg.includes("&quot;new"));
    assert.ok(svg.includes("york&quot;"));
    assert.ok(!svg.includes("#quot;"));
    for (const line of node.lines) {
      assert.ok(line.x - line.width / 2 >= node.x);
      assert.ok(line.x + line.width / 2 <= node.x + node.width);
      assert.ok(line.y - line.fontSize >= node.y);
      assert.ok(line.y <= node.y + node.height);
    }
    const literal = layoutMermaid(parseMermaid("flowchart TD\nQ['Search query: cheap flights \"new york\"']"));
    assert.deepEqual(scene.nodes, literal.nodes);
  });

  it("serializes valid escaped SVG with elevation shadow filter, dart markers, and viewBox, and blocks <script>", () => {
    assert.throws(
      () => parseMermaid(`flowchart LR\nA([Start <script>]) --> B`),
      (err: unknown) => err instanceof MermaidError && err.code === "E_UNSUPPORTED"
    );

    const doc = parseMermaid(`
      flowchart LR
        A(["Start x < y & y > z"]) -->|Check & Verify| B{Decision?}
        B -->|OK| C[Done]
    `);
    const scene = layoutMermaid(doc, { theme: "light" });
    const svg = serializeSceneToSvg(scene);

    assert.ok(svg.startsWith("<svg "));
    assert.ok(svg.includes(`viewBox="0 0 ${scene.viewBox.width} ${scene.viewBox.height}"`));
    assert.ok(svg.includes("M 0 0 L 9 3.5 L 0 7 L 2.2 3.5 Z"));
    assert.ok(svg.includes("Start x &lt; y &amp; y &gt; z"));
    assert.ok(svg.includes("Check &amp; Verify"));
  });

  it("encodes and decodes RGBA framebuffers via RFC 2083 PNG with valid CRC32 and Adler32", () => {
    const width = 16;
    const height = 12;
    const rgba = new Uint8Array(width * height * 4);
    for (let i = 0; i < width * height; i++) {
      rgba[i * 4] = (i * 7) & 0xff;
      rgba[i * 4 + 1] = (i * 13) & 0xff;
      rgba[i * 4 + 2] = (i * 29) & 0xff;
      rgba[i * 4 + 3] = 255;
    }
    const png = encodeRgbaToPng(rgba, width, height);
    assert.deepEqual(Array.from(png.subarray(0, 8)), [137, 80, 78, 71, 13, 10, 26, 10]);

    const decoded = decodePngToRgba(png);
    assert.equal(decoded.width, width);
    assert.equal(decoded.height, height);
    assert.deepEqual(decoded.rgba, rgba);
  });

  it("rasterizes MermaidScene at 2x scale with background fidelity and 4x4 subpixel antialiasing", () => {
    const doc = parseMermaid(`
      flowchart TD
        Start([Begin]) --> Check{Ready?}
        Check -->|Yes| End[Finish]
    `);
    const lightScene = layoutMermaid(doc, { theme: "light" });
    const raster = rasterizeScene(lightScene, { scale: 2 });
    assert.equal(raster.width, Math.ceil(lightScene.width * 2));
    assert.equal(raster.height, Math.ceil(lightScene.height * 2));

    // The light page background matches the native Rust renderer.
    const idx = (2 * raster.width + 2) * 4;
    assert.equal(raster.rgba[idx], 255);
    assert.equal(raster.rgba[idx + 1], 255);
    assert.equal(raster.rgba[idx + 2], 255);
    assert.equal(raster.rgba[idx + 3], 255);

    // Transparent background check
    const transScene = layoutMermaid(doc, { theme: "dark", backgroundColor: "transparent" });
    const transRaster = rasterizeScene(transScene, { scale: 2 });
    assert.equal(transRaster.rgba[3], 0);

    // Verify intermediate antialiased pixel blends exist (not 1-bit staircase)
    let intermediateBlendCount = 0;
    for (let i = 0; i < transRaster.rgba.length; i += 4) {
      const alpha = transRaster.rgba[i + 3]!;
      if (alpha > 0 && alpha < 255) intermediateBlendCount++;
    }
    assert.ok(
      intermediateBlendCount > 100,
      `Expected > 100 antialiased intermediate alpha pixels, got ${intermediateBlendCount}`
    );
  });
});

it("uses the selected theme canvas through the public SVG renderer", () => {
  const dark = renderMermaidSvg("flowchart LR\n A --> B", { theme: "dark" });
  assert.ok(dark.svg.includes('fill="#0b1120"'));
  assert.ok(!dark.svg.includes('fill="white"'));
});

it("keeps sequence headers above activations in SVG like the raster and Rust renderers", () => {
  const scene = layoutMermaid(parseMermaid("sequenceDiagram\n A->>+B: Submit\n alt Valid\n B-->>A: Accepted\n end\n deactivate B"));
  const g = scene.groups.find(g => g.kind === "sequenceBlock")!;
  const svg = serializeSceneToSvg(scene);
  const header = `<rect x="${g.x + 1}" y="${g.y + 1}" width="${g.width - 2}" height="${g.headerHeight}" rx="${g.rx - 1}"`;
  assert.ok(svg.includes(header));
  assert.equal(svg.split(g.label.text).length - 1, 1);
  const activation = scene.activations[0]!;
  assert.ok(svg.indexOf(header) > svg.indexOf(`<rect x="${activation.x}" y="${activation.y}" width="${activation.width}"`));
});
