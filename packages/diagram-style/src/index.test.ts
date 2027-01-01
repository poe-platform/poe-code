import { describe, expect, it } from 'vitest';
import { createDrawingStyle, defaultStyle, sketchStyle } from './index.js';

describe('drawing styles', () => {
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
    const result = sketchStyle.styleSvg('<svg><text fill="#000">label</text><rect width="10" height="10" fill="white"/><path fill="none" stroke="gold" d="M0 0L1 1"/></svg>');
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
    expect(result).toContain('<rect rx="2"');
    expect(result).toContain('</path>');
    expect(sketchStyle.styleSvg('<svg><rect width="oops')).toBe('<svg><rect width="oops');
  });
});
