import { describe, expect, it } from 'vitest';
import { createHash } from 'node:crypto';
import { createDrawingStyle, defaultStyle, sketchStyle } from './index.js';

describe('drawing styles', () => {
  it('embeds the original Gallery Ink WOFF2 once and preserves SVG bounds and text placement', () => {
    const svg = '<svg width="640" height="360" viewBox="-10 -20 640 360"><text x="24" y="42" text-anchor="middle" font-size="18">Gallery Ink</text><svg width="80" height="40"><text>Nested</text></svg></svg>';
    const result = sketchStyle.styleSvg(svg);
    expect(sketchStyle.fontFamily).toBe('Gallery Ink, Chalkboard SE, Bradley Hand, Segoe Print, Comic Sans MS, cursive');
    expect(result.match(/@font-face/g)).toHaveLength(1);
    expect(result).toContain('font-family:"Gallery Ink"');
    expect(result).toContain('format("woff2")');
    expect(result).toContain('width="640" height="360" viewBox="-10 -20 640 360"');
    expect(result).toContain('x="24" y="42" text-anchor="middle" font-size="18"');
    const encoded = result.match(/data:font\/woff2;base64,([A-Za-z0-9+/=]+)/)?.[1];
    expect(encoded).toBeDefined();
    expect(createHash('sha256').update(Buffer.from(encoded!, 'base64')).digest('hex')).toBe('5bf898c8b37267a4e1fef788df069c291df2c6dfe16a5d3940307cdb151d3d5b');
  });
  it('leaves classic output exact and honors explicit custom font overrides', () => {
    const svg = '<svg font-family="Arial"><text font-family="Custom">hello</text></svg>';
    expect(defaultStyle.styleSvg(svg)).toBe(svg);
    expect(createDrawingStyle({}).styleSvg(svg)).toBe(svg);
    const result = createDrawingStyle({ ...sketchStyle, fontFamily: 'Georgia' }).styleSvg(svg);
    expect(result).toContain('font-family="Georgia"');
    expect(result).toContain('font-family="Custom"');
    expect(result).not.toContain('@font-face');
    expect(result).not.toContain('Gallery Ink');
  });
  it('omits embedded fonts from drawings without text and malformed SVG', () => {
    for (const svg of ['<svg/>', '<svg><rect width="20" height="10"/></svg>', '<svg><!-- <text>comment</text> --><![CDATA[<text>data</text>]]></svg>', '<svg><text>broken']) {
      expect(sketchStyle.styleSvg(svg)).not.toContain('@font-face');
    }
  });
  it('allows live renderers to load Gallery Ink once and suppress per-frame font data', () => {
    const svg = '<svg><text>live</text></svg>';
    const standalone = sketchStyle.styleSvg(svg);
    const live = sketchStyle.styleSvg(svg, { embedFont: false });
    expect(standalone).toContain('@font-face');
    expect(live).not.toContain('@font-face');
    expect(live).not.toContain('base64');
    expect(live).toContain('font-family="Gallery Ink,');
    expect(standalone.replace(/<style>@font-face[\s\S]*?<\/style>/, '')).toBe(live);
  });
  it('is immutable, pure, and identity by default', () => {
    const svg = '<svg><rect width="10" height="20"/></svg>';
    expect(defaultStyle.styleSvg(svg)).toBe(svg);
    expect(createDrawingStyle({}).styleSvg(svg)).toBe(svg);
    expect(Object.isFrozen(sketchStyle)).toBe(true);
    const options = { ink: '#abc' };
    const style = createDrawingStyle(options);
    options.ink = 'red';
    expect(style.ink).toBe('#abc');
    expect(sketchStyle.styleSvg(svg)).toBe(sketchStyle.styleSvg(svg));
  });
  it('bows segments deterministically while keeping endpoints and identity', () => {
    const svg = '<svg><line id="edge" aria-label="A &amp; B" x1="0" y1="0" x2="100" y2="0" stroke="black"/></svg>';
    const result = sketchStyle.styleSvg(svg);
    expect(result).toContain('d="M 0 0 Q 50 -0.94 100 0"');
    expect(result).toContain('id="edge"');
    expect(result).toContain('aria-label="A &amp; B"');
    expect(result).toContain('stroke="#20232b"');
    expect(result).not.toContain('<filter');
  });
  it('preserves definitions, special colors, nested metadata, quoted delimiters, and authored background', () => {
    const defs = '<defs><rect id="symbol" width="10" height="10" fill="white"/></defs>';
    const svg = '<svg style="background:gold">' + defs + '<g id="group"><title>A &gt; B</title><rect id="node" width="20" height="10" fill="gold" data-label="a > b"/><text fill="red">hello</text></g></svg>';
    const result = sketchStyle.styleSvg(svg);
    expect(result).toContain(defs);
    expect(result).toContain('style="background:gold"');
    expect(result).toContain('fill="gold"');
    expect(result).toContain('data-label="a > b"');
    expect(result).toContain('<title>A &gt; B</title>');
    expect(result).toContain('fill="red"');
    expect(result.split('hello')).toHaveLength(2);
  });
  it('styles text and default fills without changing special paint', () => {
    const result = sketchStyle.styleSvg('<svg><text fill="#000">label</text><rect x="10" width="10" height="10" fill="white"/><path fill="none" stroke="gold" d="M0 0L1 1"/></svg>');
    expect(result).toContain('fill="#20232b"');
    expect(result).toContain('fill="#e2edff"');
    expect(result).toContain('stroke="gold"');
    expect(result).toContain('fill="none"');
  });
  it('preserves CSS geometry, hit targets and inherited authored paint', () => {
    const target = '<rect pointer-events="all" fill="transparent" width="20" height="10"/>';
    const result = sketchStyle.styleSvg('<svg>' + target + '<line class="edge" x2="100"/><g fill="gold" stroke-width="8"><text>gold</text></g></svg>');
    expect(result).toContain(target);
    expect(result).toContain('<line class="edge"');
    expect(result).not.toContain('<text fill=');
    expect(result).toContain('stroke-width="8"');
  });
  it('matches native palettes, preserves custom fonts and does not fill line bows', () => {
    const result = sketchStyle.styleSvg('<svg><text fill="#0f172a" font-family="Arial">x</text><rect fill="#eff6ff" stroke="#cbd5e1" width="10" height="10"/><line stroke="#64748b" x2="100"/><text font-family="Custom">y</text></svg>');
    expect(result).not.toContain('#0f172a');
    expect(result).not.toContain('#eff6ff');
    expect(result).not.toContain('#cbd5e1');
    expect(result).not.toContain('#64748b');
    expect(result).toContain('fill="none"');
    expect(result).not.toContain('font-family="Arial"');
    expect(result).toContain('font-family="Custom"');
  });
  it('does not outline transparent targets through inherited root paint', () => {
    const target = '<rect pointer-events="all" fill="transparent" width="20" height="10"/>';
    const result = sketchStyle.styleSvg('<svg>' + target + '<g stroke="gold"><line x2="100"/></g><line x2="100"/></svg>');
    expect(result.slice(0, result.indexOf('>'))).not.toContain('stroke=');
    expect(result).toContain(target);
    expect(result).toContain('<g stroke="gold"><path ');
    const inheritedLine = result.slice(result.indexOf('<g'), result.indexOf('</g>'));
    expect(inheritedLine).not.toContain('stroke="#20232b"');
    expect(result).toContain('stroke="#20232b"');
  });
  it('preserves white canvas geometry without consuming random segments', () => {
    const result = sketchStyle.styleSvg('<svg><rect width="100" height="100" fill="white"/><line x2="100"/></svg>');
    expect(result).toContain('<rect width="100" height="100" fill="#ffffff"/>');
    expect(result).toContain('d="M 0 0 Q 50 -0.94 100 0"');
  });
  it('bows rounded renderer nodes, styles standard fonts and retains corner anchors', () => {
    const result = sketchStyle.styleSvg('<svg><g class="graph"><rect x="0" y="0" width="100" height="100" fill="white"/><g class="node"><rect x="10" y="10" width="80" height="40" rx="6" stroke="#7495b8" stroke-width="0.938"/><text font-family="Helvetica">A</text></g></g></svg>');
    expect(result).toContain('<rect x="0" y="0" width="100" height="100" fill="#ffffff"/>');
    expect(result).toContain('d="M 16 10 Q 50 9.06 84 10 Q 90 10 90 16');
    expect(result).toContain('stroke-width="2"');
    expect(result).not.toContain('Helvetica');
  });
  it('bows compact straight circuit paths without changing voltage colors or curved paths', () => {
    const curve = '<path d="M0 0C1 2 3 4 5 6" stroke="gold"/>';
    const result = sketchStyle.styleSvg('<svg font-family="system-ui, sans-serif"><path d="M0 0L100 0M10 10H20V30" fill="none" stroke="#ff0000"/>' + curve + '</svg>');
    expect(result).toContain('d="M 0 0 Q 50 -0.94 100 0 M 10 10 Q');
    expect(result).toContain('stroke="#ff0000"');
    expect(result).toContain(curve);
    expect(result).not.toContain('system-ui');
  });
  it('escapes new attributes and rejects unsafe or unbounded options', () => {
    expect(createDrawingStyle({fontFamily: 'A "quoted" & B'}).styleSvg('<svg/>')).toContain('A &quot;quoted&quot; &amp; B');
    expect(() => createDrawingStyle({ roughness: Infinity })).toThrow();
    expect(() => createDrawingStyle({ strokeWidth: -1 })).toThrow();
    expect(() => createDrawingStyle({ ink: 'red;display:none' })).toThrow();
  });
  it('handles closing shape tags, rounded rectangles, comments and malformed SVG conservatively', () => {
    const svg = '<svg><!-- <line/> --><rect rx="2" width="10" height="10"/><line x2="10"></line></svg>';
    const result = sketchStyle.styleSvg(svg);
    expect(result).toContain('<!-- <line/> -->');
    expect(result).toContain(' Q 10 0 10 2');
    expect(result).toContain('</path>');
    expect(sketchStyle.styleSvg('<svg><rect width="oops')).toBe('<svg><rect width="oops');
  });
});

it('preserves routed edges without shifting the shared node seed', () => {
  const result = sketchStyle.styleSvg('<svg><g class="mmdc-edge"><path d="M 20 10 L 50 10" fill="none" stroke="#64748b" stroke-width="1.25"/></g><rect width="100" height="20" fill="#edf5ff" stroke="#7495b8"/></svg>');
  expect(result).toContain('d="M 20 10 L 50 10"');
  expect(result).toContain('stroke-width="1.25"');
  expect(result).toContain('d="M 0 0 Q 50 -0.94 100 0');
});

it('preserves the dark circuit canvas and light ink across a dark theme redraw', () => {
  const result = sketchStyle.styleSvg('<svg aria-label="Circuit simulation"><rect width="100%" height="100%" fill="#0b1120"/><text fill="#f8fafc">Circuit</text></svg>');
  expect(result).toContain('<rect width="100%" height="100%" fill="#0b1120"/>');
  expect(result).toContain('fill="#f8fafc"');
});

it('maps dark circuit surfaces without changing signal colors', () => {
  const result = sketchStyle.styleSvg('<svg aria-label="Circuit simulation"><circle fill="#1e293b" stroke="#94a3b8"/><line x2="10" stroke="#ef4444"/></svg>');
  expect(result).toContain('fill="#e2edff" stroke="#20232b"');
  expect(result).toContain('stroke="#ef4444"');
});

it('uses the native zero seed when only roughness is injected', () => {
  const svg = '<svg><line x2="100"/></svg>';
  expect(createDrawingStyle({ roughness: 1 }).styleSvg(svg)).toEqual(createDrawingStyle({ roughness: 1, seed: 0 }).styleSvg(svg));
});

it('uses the circuit canvas for paper under strict style-src', () => {
  const svg = sketchStyle.styleSvg('<svg aria-label="Circuit simulation"><rect width="100%" height="100%" fill="#f8fafc"/></svg>');
  expect(svg).not.toContain('style="');
  expect(svg).toContain('fill="#ffffff"');
});

it('respects routed edges with multiple classes and keeps their arrows attached', () => {
  for (const name of ['edge selected', 'selected mmdc-edge']) {
    const svg = sketchStyle.styleSvg(`<svg><g class="${name}"><path d="M0 0L100 0"/><polygon points="100,0 96,3 96,-3" fill="black"/></g></svg>`);
    expect(svg).toContain('d="M0 0L100 0"');
    expect(svg).toContain('points="100,0 96,3 96,-3" fill="#20232b"');
  }
});

it('reduces bow on tiny segments while preserving the terminals', () => {
  expect(sketchStyle.styleSvg('<svg><line x2="8"/></svg>')).toContain('M 0 0 Q 4 -0.067 8 0');
});

it('preserves chart grid hierarchy, series colors and dark radar contrast', () => {
  for (const [id, color] of [['radar_grid_1', '#cbd5e1'], ['radar_axis_0', '#64748b'], ['radar_curve_1', '#64748b'], ['radar_swatch_1', '#64748b'], ['grid_0', '#cbd5e1'], ['line_1_1', '#64748b'], ['x_middle', '#cbd5e1']]) {
    const group = `<g class="mmdc-edge" data-id="${id}"><path d="M0 0L100 0" fill="none" stroke="${color}"/></g>`;
    expect(sketchStyle.styleSvg(`<svg>${group}</svg>`)).toContain(group);
    expect(sketchStyle.styleSvg(`<svg><rect width="100" height="100" fill="#0b1120"/>${group}</svg>`)).toContain(group);
  }
});

it('does not invent outlines on fill-only headers or inherited fills', () => {
  for (const shape of ['<rect width="100" height="30" fill="#e2e8f080"/>', '<g fill="gold"><rect width="100" height="30"/></g>']) {
    const result = sketchStyle.styleSvg(`<svg>${shape}</svg>`);
    expect(result).not.toContain('stroke="#20232b"');
  }
});

it('preserves scope signal samples exactly, including nested scope geometry', () => {
  for (const attr of ['data-scope-trace', 'data-scope-xy', 'data-scope-spectrum']) {
    const path = `<path ${attr}="0" d="M0 0L2 8L4 0" fill="none" stroke="#00ff00"/>`;
    expect(sketchStyle.styleSvg(`<svg>${path}</svg>`)).toContain(path);
    const group = `<g ${attr}="0"><path d="M0 0L2 8L4 0" fill="none" stroke="#00ff00"/></g>`;
    expect(sketchStyle.styleSvg(`<svg>${group}</svg>`)).toContain(group);
  }
});

it('preserves dark scope backgrounds with their signal colors while sketching the circuit', () => {
  const scope = '<g data-scope="0"><rect x="16" y="200" width="280" height="218" rx="8" fill="#1e293b" stroke="#334155"/><text fill="#f8fafc">Voltage</text><svg x="32" y="234" width="248" height="110"><path d="M0 0L248 0" stroke="#334155"/><path data-scope-trace="0" d="M0 50L248 10" fill="none" stroke="#60a5fa"/></svg><text fill="#fbbf24">I1 · 1 mA/div</text></g>';
  const result = sketchStyle.styleSvg('<svg aria-label="Circuit simulation"><rect width="100%" height="100%" fill="#0b1120"/><circle fill="#1e293b" stroke="#94a3b8"/>' + scope + '</svg>');
  expect(result).toContain(scope);
  expect(result).toContain('fill="#0b1120"');
  expect(result).toContain('fill="#1e293b" stroke="#94a3b8"');
});

it('preserves quadrant label connector geometry and dark-theme paint', () => {
  const group = '<g class="mmdc-node" data-id="point_leader_7"><rect x="20" y="20" width="40" height="40" fill="transparent" stroke="transparent"/><line x1="20" y1="20" x2="60" y2="60" stroke="#64748b" stroke-width="1"/></g>';
  expect(sketchStyle.styleSvg(`<svg><rect width="100" height="100" fill="#0b1120"/>${group}</svg>`)).toContain(group);
});

it('retains the high contrast surface of Mermaid key badges', () => {
  const badge = '<rect x="592" y="77" width="26" height="15" rx="4" fill="#eff6ff" stroke="#60a5fa" stroke-width="1"/>';
  const result = sketchStyle.styleSvg('<svg>' + badge + '<text fill="#2563eb">PK</text></svg>');
  expect(result).toContain('fill="#eff6ff"');
  expect(result).toContain('fill="#2563eb"');
});

it.each([
  '<text font-family="Custom">A</text>',
  '<g font-family="Georgia"><text>A</text></g>',
  '<text style="font-family: Georgia">A</text>',
  '<text> <tspan font-family="Custom">A</tspan></text>',
  '<defs><text>A</text></defs>',
  '<g data-scope="1"><text>A</text></g>',
  '<text/><text> </text>',
])('skips the font payload for %s', content => {
  const result = sketchStyle.styleSvg('<svg>' + content + '</svg>');
  expect(result.length).toBeLessThan(500);
});

it('embeds once across restyling and follows inherited fonts through spans', () => {
  const svg = '<svg font-family="Custom"><text><tspan font-family="Arial">A</tspan></text></svg>';
  const result = sketchStyle.styleSvg(svg);
  expect(result.match(/@font-face/g)).toHaveLength(1);
  expect(sketchStyle.styleSvg(result).match(/@font-face/g)).toHaveLength(1);
  expect(sketchStyle.styleSvg('<svg><text><![CDATA[A]]></text></svg>')).toContain('@font-face');
});

it.each(['background: #0B1120', 'display:block; background-color: #111;', 'background:black'])('keeps light strokes and labels on %s', style => {
  const svg = '<svg style="' + style + '"><line stroke="#cbd5e1" x2="50"/><text fill="#cbd5e1">Label</text><text fill="gold">Custom</text></svg>';
  const result = sketchStyle.styleSvg(svg, { embedFont: false });
  expect(result).toContain('stroke="#cbd5e1"');
  expect(result).toContain('fill="#cbd5e1"');
  expect(result).toContain('fill="gold"');
  expect(defaultStyle.styleSvg(svg)).toBe(svg);
});

it('does not treat a small dark node as the canvas', () => {
  const svg = '<svg width="500" height="300"><rect width="10" height="10" fill="#111"/><text>Label</text></svg>';
  expect(sketchStyle.styleSvg(svg)).toContain('fill="#20232b"');
});

it('keeps custom ink on a dark root and inherited custom fonts in nested SVG', () => {
  const style = createDrawingStyle({ ...sketchStyle, ink: 'orange' });
  const result = style.styleSvg('<svg style="background:#111" font-family="Custom"><svg><text>Label</text></svg></svg>');
  expect(result).toContain('fill="orange"');
  expect(result).not.toContain('@font-face');
});

it('keeps custom gray text while sketching neutral strokes', () => {
  const result = sketchStyle.styleSvg('<svg><text font-family="Menlo" fill="#333333">Start</text><line stroke="#333333" x2="50"/></svg>');
  expect(result).toContain('font-family="Menlo" fill="#333333"');
  expect(result).toContain('stroke="#20232b"');
});

it('keeps axis ink dark beside a partial navy plot', () => {
  const result = sketchStyle.styleSvg('<svg width="160" height="60"><rect width="90" height="60" fill="#0b1120"/><text x="100" y="35">Axis</text></svg>', { embedFont: false });
  expect(result).toContain('fill="#20232b"');
});

it('keeps distinct fills for identified swatches', () => {
  const result = sketchStyle.styleSvg('<svg><rect id="neutral" width="35" height="40" fill="#eff6ff"/><rect id="low" x="45" width="35" height="40" fill="#ececff"/></svg>');
  expect(result).toContain('fill="#eff6ff"');
  expect(result).toContain('fill="#ececff"');
});
