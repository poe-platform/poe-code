import assert from "node:assert/strict";
import { it } from "node:test";
import { MermaidError, renderMermaidSvg, renderMermaidSvgAsync } from "./index.js";

const source = 'flowchart LR\nA["x < y & z"] --> B[Done]\nstyle A fill:#abcdef,stroke:#123456';
const options = Object.freeze({ svgId: 'chart"&', title: "Title & text", description: "Description <text>" });

for (const render of [renderMermaidSvg, renderMermaidSvgAsync]) {
  it(`${render.name} injects one immutable style after serialization and preserves the default`, async () => {
    const plain = await render(source, options);
    let calls = 0;
    const drawingStyle = Object.freeze({
      styleSvg(svg: string) {
        assert.equal(this, drawingStyle);
        calls++;
        assert.equal(svg, plain.svg);
        return svg + "<!-- styled é 😀 -->";
      }
    });
    const styled = await render(source, Object.freeze({ ...options, drawingStyle }));
    assert.equal(calls, 1);
    assert.equal(styled.svg, plain.svg + "<!-- styled é 😀 -->");
    assert.equal(styled.accounting.outputBytes, new TextEncoder().encode(styled.svg).byteLength);
    assert.deepEqual(
      { ...styled, svg: plain.svg, accounting: plain.accounting },
      plain
    );
    assert.deepEqual(await render(source, { ...options, drawingStyle: { styleSvg: svg => svg } }), plain);
    assert.deepEqual(await render(source, options), plain);
  });

  it(`${render.name} uses the host style unless a render style overrides it`, async () => {
    const plain = await render(source);
    const host = Object.freeze({ styleSvg: (svg: string) => svg + "<!-- host -->" });
    assert.equal((await render(source, { settings: { drawingStyle: host } })).svg, plain.svg + "<!-- host -->");
    assert.equal((await render(source, {
      settings: { drawingStyle: host },
      drawingStyle: { styleSvg: svg => svg + "<!-- render -->" }
    })).svg, plain.svg + "<!-- render -->");
  });

  it(`${render.name} enforces the final UTF-8 output and retained memory budgets`, async () => {
    const plain = await render(source);
    const suffix = "<!-- 😀 -->";
    const drawingStyle = { styleSvg: (svg: string) => svg + suffix };
    const bytes = new TextEncoder().encode(plain.svg + suffix).byteLength;
    assert.equal((await render(source, { drawingStyle, limits: { maxOutputBytes: bytes } })).accounting.outputBytes, bytes);
    await assert.rejects(async () => render(source, { drawingStyle, limits: { maxOutputBytes: bytes - 1 } }),
      (error: unknown) => error instanceof MermaidError && error.limit === "maxOutputBytes");
    await assert.rejects(async () => render(source, { drawingStyle, limits: { maxMemoryBytes: plain.accounting.memoryBytes } }),
      (error: unknown) => error instanceof MermaidError && error.limit === "maxMemoryBytes");
    const compact = '<svg xmlns="http://www.w3.org/2000/svg"/>';
    assert.equal((await render(source, {
      drawingStyle: { styleSvg: () => compact }, limits: { maxOutputBytes: compact.length }
    })).accounting.outputBytes, compact.length);
  });
}

it("measures cursive flow labels before routing, honoring explicit sizes", () => {
  const drawingStyle = { fontFamily: "Bradley Hand, cursive", styleSvg: (s:string) => s };
  const flow = "flowchart LR\nA[Server request validation] --> B[Done]";
  const result = renderMermaidSvg(flow, {drawingStyle});
  assert.match(result.svg, /font-size="15"/);
  assert.match(renderMermaidSvg(flow, {drawingStyle, theme:{fontSize:17}}).svg, /font-size="17"/);
  assert.match(renderMermaidSvg(flow).svg, /font-size="13"/);
});
