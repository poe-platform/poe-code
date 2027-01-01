import { galleryInkWoff2 } from './gallery-ink.js';

const galleryInkFontFace = '<style>@font-face{font-family:"Gallery Ink";src:url("data:font/woff2;base64,' + galleryInkWoff2 + '") format("woff2");font-weight:400;font-style:normal}</style>';

/** Pure styling for trusted, generated SVG. This is not an SVG sanitizer. */
export interface DrawingStyleOptions {
  readonly fontFamily?: string;
  readonly ink?: string;
  readonly fill?: string;
  readonly paper?: string;
  readonly strokeWidth?: number;
  readonly roughness?: number;
  readonly seed?: number;
}
export interface DrawingStyle extends DrawingStyleOptions {
  readonly styleSvg: (svg: string, options?: { embedFont?: boolean }) => string;
}

type Attribute = { name: string; value: string; start: number; end: number };
const galleryFont = /^\s*(?:"Gallery Ink"|'Gallery Ink'|Gallery Ink)\s*(?:,|$)/i;
type Frame = { gallery: boolean; label: boolean; name: string; outputName: string; protected: boolean; fill?: string; stroke?: string; className?: string; edge: boolean };
const whitespace = (c: string) => c === ' ' || c === '\n' || c === '\r' || c === '\t';
const escape = (value: string) => value.split('&').join('&amp;').split('"').join('&quot;').split('<').join('&lt;').split('>').join('&gt;');
const format = (value: number) => String(Number(value.toFixed(3)));
const inkColors = new Set(['black', '#000', '#000000', 'currentcolor', '#333', '#333333', '#7495b8', '#203c58', '#637f96', '#9370db', '#0f172a', '#64748b', '#cbd5e1', '#475569']);
const fillColors = new Set(['white', '#fff', '#ffffff', '#edf5ff', '#ececff', '#e8e8ff', '#eff6ff']);

function attributes(tag: string, offset: number): Attribute[] | undefined {
  const result: Attribute[] = [];
  let i = offset;
  while (i < tag.length) {
    while (whitespace(tag[i])) i++;
    if (tag[i] === '/' || tag[i] === '>') return result;
    const start = i;
    while (i < tag.length && !whitespace(tag[i]) && tag[i] !== '=' && tag[i] !== '>') i++;
    const name = tag.slice(start, i);
    while (whitespace(tag[i])) i++;
    if (!name || tag[i++] !== '=') return undefined;
    while (whitespace(tag[i])) i++;
    const quote = tag[i++];
    if (quote !== '"' && quote !== "'") return undefined;
    const valueStart = i;
    while (i < tag.length && tag[i] !== quote) i++;
    if (i === tag.length) return undefined;
    result.push({ name, value: tag.slice(valueStart, i), start, end: ++i });
  }
  return undefined;
}

// Read only absolute straight commands; unsupported or malformed paths stay intact.
function straightPaths(source: string): { points: number[][]; close: boolean }[] | undefined {
  const tokens: (string | number)[] = [];
  for (let i = 0; i < source.length;) {
    const c = source[i];
    if (whitespace(c) || c === ',') { i++; continue; }
    if ('MLHVZ'.includes(c)) { tokens.push(c); i++; continue; }
    const start = i;
    if (c === '+' || c === '-') i++;
    let digits = false;
    while (i < source.length && source[i] >= '0' && source[i] <= '9') { i++; digits = true; }
    if (source[i] === '.') {
      i++;
      while (i < source.length && source[i] >= '0' && source[i] <= '9') { i++; digits = true; }
    }
    if (!digits) return undefined;
    if (source[i] === 'e' || source[i] === 'E') {
      i++;
      if (source[i] === '+' || source[i] === '-') i++;
      const exponent = i;
      while (i < source.length && source[i] >= '0' && source[i] <= '9') i++;
      if (i === exponent) return undefined;
    }
    const value = Number(source.slice(start, i));
    if (!Number.isFinite(value) || Math.abs(value) > 1e9) return undefined;
    tokens.push(value);
  }
  const result: { points: number[][]; close: boolean }[] = [];
  let command = '';
  let current: { points: number[][]; close: boolean } | undefined;
  for (let i = 0; i < tokens.length;) {
    if (typeof tokens[i] === 'string') command = tokens[i++] as string;
    if (command === 'Z') {
      if (!current || current.points.length < 2) return undefined;
      current.close = true;
      current = undefined;
      command = '';
      continue;
    }
    if (!command) return undefined;
    const x = tokens[i++];
    if (typeof x !== 'number') return undefined;
    const y = command === 'M' || command === 'L' ? tokens[i++] : 0;
    if (typeof y !== 'number') return undefined;
    if (command === 'M') { current = { points: [[x, y]], close: false }; result.push(current); command = 'L'; }
    else {
      if (!current) return undefined;
      const last = current.points[current.points.length - 1];
      current.points.push(command === 'H' ? [x, last[1]] : command === 'V' ? [last[0], x] : [x, y]);
    }
  }
  return result.length && result.every(path => path.points.length >= 2) ? result : undefined;
}

function darkBackground(color: string): boolean {
  if (color === 'black') return true;
  if (!/^#([\da-f]{3}|[\da-f]{6})$/i.test(color)) return false;
  const rgb = parseInt(color.length === 4 ? color.slice(1).replace(/./g, 'function applyStylefunction applyStyle') : color.slice(1), 16);
  return 299 * (rgb >> 16) + 587 * ((rgb >> 8) & 255) + 114 * (rgb & 255) < 128000;
}

function applyStyle(svg: string, style: DrawingStyleOptions, embedFont: boolean): string {
  let state = (style.seed ?? 0) >>> 0;
  const roughness = style.roughness ?? 0;
  const frames: Frame[] = [];
  const output: string[] = [];
  let circuit = false;
  let cursor = 0;
  let fontIndex = -1;
  const needsFont = embedFont && !svg.includes(galleryInkFontFace);
  let hasText = false;
  let dark = false;
  let root: Map<string, string> | undefined;
  const bowed = (points: number[][], close: boolean): string => {
    let d = `M ${format(points[0][0])} ${format(points[0][1])}`;
    const count = points.length + (close ? 1 : 0);
    for (let i = 1; i < count; i++) {
      const a = points[i - 1];
      const b = points[i % points.length];
      const dx = b[0] - a[0], dy = b[1] - a[1];
      const length = Math.hypot(dx, dy);
      state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
      const bend = Math.min(1, Math.max(0.25, length / 20)) * (state / 4294967296 - 0.5) * 2 * Math.min(length * 0.04, roughness * 1.5);
      const x = (a[0] + b[0]) / 2 - (length ? dy / length * bend : 0);
      const y = (a[1] + b[1]) / 2 + (length ? dx / length * bend : 0);
      d += ` Q ${format(x)} ${format(y)} ${format(b[0])} ${format(b[1])}`;
    }
    return d + (close ? ' Z' : '');
  };
  while (cursor < svg.length) {
    const start = svg.indexOf('<', cursor);
    if (start < 0) { output.push(svg.slice(cursor)); break; }
    const parent = frames[frames.length - 1];
    const content = svg.slice(cursor, start);
    if (needsFont && parent?.label && parent.gallery && /\S/.test(content)) hasText = true;
    output.push(content);
    let end: number;
    if (svg.startsWith('<!--', start) || svg.startsWith('<![CDATA[', start)) {
      const marker = svg.startsWith('<!--', start) ? '-->' : ']]>';
      end = svg.indexOf(marker, start + 4);
      if (end < 0) return svg;
      cursor = end + marker.length;
      if (marker === ']]>' && needsFont && parent?.label && parent.gallery && /\S/.test(svg.slice(start + 9, end))) hasText = true;
      output.push(svg.slice(start, cursor));
      continue;
    }
    let quote = '';
    for (end = start + 1; end < svg.length; end++) {
      const c = svg[end];
      if (quote) { if (c === quote) quote = ''; }
      else if (c === '"' || c === "'") quote = c;
      else if (c === '>') break;
    }
    if (end === svg.length) return svg;
    cursor = end + 1;
    const tag = svg.slice(start, cursor);
    if (tag[1] === '!' || tag[1] === '?') { output.push(tag); continue; }
    const closing = tag[1] === '/';
    let nameEnd = closing ? 2 : 1;
    const nameStart = nameEnd;
    while (nameEnd < tag.length && !whitespace(tag[nameEnd]) && tag[nameEnd] !== '/' && tag[nameEnd] !== '>') nameEnd++;
    const name = tag.slice(nameStart, nameEnd);
    if (closing) {
      const frame = frames.pop();
      if (!frame || frame.name !== name) return svg;
      output.push(frame.outputName === name ? tag : '</' + frame.outputName + tag.slice(nameEnd));
      continue;
    }
    const attrs = attributes(tag, nameEnd);
    if (!attrs) return svg;
    const values = new Map(attrs.map(a => [a.name, a.value]));
    if (!parent) {
      root = values;
      circuit = values.get('aria-label') === 'Circuit simulation';
    }
    // Plot geometry and its paint encode data, including neutral-colored series and grids.
    const plot = attrs.some(attr => attr.name === 'data-scope' || attr.name.startsWith('data-scope-'))
      || ((values.get('class') ?? '').split(/\s+/).includes('mmdc-node')
        && /^point_leader_\d+$/.test(values.get('data-id') ?? ''))
      || ((values.get('class') ?? '').split(/\s+/).includes('mmdc-edge')
        && /^(radar_(grid|axis|curve|swatch)_\d+|grid_\d+|line_\d+_\d+|[xy]_middle)$/.test(values.get('data-id') ?? ''));
    const protectedTag = !!parent?.protected || plot || values.has('pointer-events') || values.get('fill') === 'transparent' || values.get('stroke') === 'transparent' || ['title', 'desc', 'defs', 'style', 'script', 'metadata', 'clipPath', 'mask', 'symbol', 'foreignObject', 'marker', 'pattern'].includes(name);
    const selfClosing = tag[tag.length - 2] === '/';
    const inheritedFill = values.get('fill') ?? parent?.fill;
    const inheritedStroke = values.get('stroke') ?? parent?.stroke;
    const edge = !!parent?.edge || (values.get('class') ?? '').split(/\s+/).some(token => token === 'edge' || token === 'mmdc-edge');
    const css = values.get('style') ?? '';
    const background = !parent ? /(?:^|;)\s*background(?:-color)?\s*:\s*([^;\s!]+)/i.exec(css)?.[1] : undefined;
    const paint = (values.get('fill') ?? '').toLowerCase();
    const canvas = name === 'rect' && (parent?.name === 'svg' || parent?.className === 'graph')
      && (['white', '#fff', '#ffffff', '#f8fafc'].includes(paint)
        || (paint === '#0b1120' && !root?.has('width') && !root?.has('height'))
        || (darkBackground(paint) && ['width', 'height'].every(key => values.get(key) === '100%' || (values.has(key) && values.get(key) === root?.get(key)))))
      && !['id', 'data-id', 'stroke', 'class', 'style'].some(key => values.has(key))
      && (!values.has('x') || Number(values.get('x')) === 0) && (!values.has('y') || Number(values.get('y')) === 0);
    if (!protectedTag && style.paper === '#ffffff' && (darkBackground(background ?? '') || (canvas && darkBackground(paint)))) {
      dark = true;
      style = { ...style, paper: undefined,
        ink: style.ink === sketchStyle.ink ? undefined : style.ink,
        fill: style.fill === sketchStyle.fill ? undefined : style.fill };
    }
    let outputName = name;
    let gallery = parent?.gallery ?? false;
    if (protectedTag) output.push(tag);
    else {
      const changes = new Map<string, string>();
      const removed = new Set<string>();
      const add = (key: string, value: string | undefined) => { if (value !== undefined && !values.has(key)) changes.set(key, value); };
      if (name === 'svg') {
        if (!parent) add('font-family', style.fontFamily);
        add('fill', style.fill);
        if (!circuit && style.paper && !values.has('style')) add('style', 'background-color:' + style.paper);
      }
      if (!canvas && !inheritedStroke && (!inheritedFill || inheritedFill === 'none') && !values.has('class') && !values.has('style') && ['rect', 'line', 'polygon', 'polyline', 'circle', 'ellipse', 'path'].includes(name)) add('stroke', style.ink);
      const font = (values.get('font-family') ?? '').toLowerCase();
      if (style.fontFamily && (font.startsWith('inter, -apple-system, blinkmacsystemfont,') || ['system-ui, sans-serif', 'times,serif', 'helvetica', 'arial', 'sans-serif', 'serif', 'ui-sans-serif', 'trebuchet ms', 'times', 'times new roman'].includes(font))) changes.set('font-family', style.fontFamily);
      if (needsFont) {
        const declared = /(?:^|;)\s*font-family\s*:\s*([^;!]+)/i.exec(css)?.[1] ?? changes.get('font-family') ?? values.get('font-family');
        if (declared && declared.trim() !== 'inherit') gallery = galleryFont.test(declared.replaceAll('&quot;', '"'));
      }
      if (dark && !style.ink && name === 'text' && !inheritedFill) add('fill', '#f8fafc');
      if (style.ink) {
        const stroke = values.get('stroke');
        if (stroke && (inkColors.has(stroke.toLowerCase()) || (circuit && ['#94a3b8', '#334155'].includes(stroke)))) changes.set('stroke', style.ink);
        const fill = values.get('fill');
        if (name === 'text' || name === 'tspan') {
          if (!inheritedFill || (inkColors.has(inheritedFill.toLowerCase()) && !/^#333(?:333)?$/.test(inheritedFill)) || (circuit && ['#f8fafc', '#94a3b8'].includes(inheritedFill))) changes.set('fill', style.ink);
          add('stroke', 'none');
        } else if (fill && inkColors.has(fill.toLowerCase()) && (name === 'path' || name === 'polygon')) changes.set('fill', style.ink);
      }
      const keyBadge = name === 'rect' && values.get('fill') === '#eff6ff' && values.get('stroke') === '#60a5fa';
      const swatch = name === 'rect' && values.has('id') && !inheritedStroke;
      if (style.fill && !swatch && !keyBadge && name !== 'text' && name !== 'tspan') {
        const fill = values.get('fill');
        if (fill && (fillColors.has(fill.toLowerCase()) || (circuit && ['#1e293b', '#172554'].includes(fill)))) changes.set('fill', style.fill);
      }
      if (style.strokeWidth !== undefined && name === 'svg') add('stroke-width', String(style.strokeWidth));
      if (name === 'rect' && style.strokeWidth !== undefined && ['0.938', '1.25'].includes(values.get('stroke-width') ?? '') && inkColors.has((inheritedStroke ?? '').toLowerCase())) changes.set('stroke-width', String(style.strokeWidth));
      if (canvas && style.paper) changes.set('fill', style.paper);
      if (roughness > 0 && !canvas && !values.has('class') && !values.has('style')) {
        if (name === 'svg') {
          add('stroke-linejoin', 'round');
          add('stroke-linecap', 'round');
        }
        const number = (key: string, fallback = 0) => {
          const value = values.get(key);
          return value === undefined ? fallback : value.trim() === '' ? NaN : Number(value);
        };
        let points: number[][] | undefined;
        let rounded: number[] | undefined;
        let close = false;
        let geometry: string[] = [];
        if (name === 'line') {
          points = [[number('x1'), number('y1')], [number('x2'), number('y2')]];
          geometry = ['x1', 'y1', 'x2', 'y2'];
        } else if (name === 'rect') {
          const x = number('x'), y = number('y'), w = number('width', NaN), h = number('height', NaN);
          if (w > 0 && h > 0) points = [[x, y], [x + w, y], [x + w, y + h], [x, y + h]];
          const rx = Math.min(number('rx', number('ry')), w / 2), ry = Math.min(number('ry', number('rx')), h / 2);
          if (rx > 0 && ry > 0 && points) rounded = [x, y, w, h, rx, ry];
          close = true;
          geometry = ['x', 'y', 'width', 'height', 'rx', 'ry'];
        } else if (name === 'polygon' || name === 'polyline') {
          const source = values.get('points') ?? '';
          const nums: number[] = [];
          let token = '';
          for (const c of source + ' ') {
            if (whitespace(c) || c === ',') { if (token) { nums.push(Number(token)); token = ''; } }
            else token += c;
          }
          if (nums.length >= 4 && nums.length % 2 === 0) {
            points = [];
            for (let i = 0; i < nums.length; i += 2) points.push([nums[i], nums[i + 1]]);
          }
          close = name === 'polygon';
          geometry = ['points'];
        }
        if (!(edge && name === 'polygon') && points?.every(p => p.every(v => Number.isFinite(v) && Math.abs(v) <= 1e9))) {
          outputName = 'path';
          for (const key of geometry) removed.add(key);
          if (rounded) {
            const [x, y, w, h, rx, ry] = rounded;
            const sides = [
              [[x + rx, y], [x + w - rx, y]], [[x + w, y + ry], [x + w, y + h - ry]],
              [[x + w - rx, y + h], [x + rx, y + h]], [[x, y + h - ry], [x, y + ry]],
            ];
            const corners = [[x + w, y], [x + w, y + h], [x, y + h], [x, y]];
            let d = '';
            for (let i = 0; i < 4; i++) {
              const side = bowed(sides[i], false);
              d += i === 0 ? side : side.slice(side.indexOf(' Q'));
              const next = sides[(i + 1) % 4][0];
              d += ' Q ' + corners[i].map(format).join(' ') + ' ' + next.map(format).join(' ');
            }
            changes.set('d', d + ' Z');
          } else changes.set('d', bowed(points, close));
          if (name === 'line') changes.set('fill', 'none');
        }
      }
      if (roughness > 0 && !edge && name === 'path' && !values.has('class') && !values.has('style')) {
        const subpaths = straightPaths(values.get('d') ?? '');
        if (subpaths) changes.set('d', subpaths.map(path => bowed(path.points, path.close)).join(' '));
      }
      let rendered = '<' + outputName;
      let previous = nameEnd;
      for (const attr of attrs) {
        rendered += tag.slice(previous, attr.start);
        if (!removed.has(attr.name)) rendered += changes.has(attr.name) ? attr.name + '="' + escape(changes.get(attr.name)!) + '"' : tag.slice(attr.start, attr.end);
        changes.delete(attr.name);
        previous = attr.end;
      }
      for (const [key, value] of changes) rendered += ' ' + key + '="' + escape(value) + '"';
      output.push(rendered + tag.slice(previous));
    }
    if (name === 'svg' && !frames.length && !selfClosing) fontIndex = output.length;
    if (!selfClosing) frames.push({ gallery, label: !protectedTag && (name === 'text' || !!parent?.label), name, outputName, protected: protectedTag, fill: inheritedFill, stroke: inheritedStroke, className: values.get('class'), edge });
  }
  if (frames.length) return svg;
  if (hasText && fontIndex >= 0) output.splice(fontIndex, 0, galleryInkFontFace);
  return output.join('');
}

export function createDrawingStyle(overrides: DrawingStyleOptions = {}): DrawingStyle {
  const options: DrawingStyleOptions = { ...overrides };
  for (const key of ['strokeWidth', 'roughness', 'seed'] as const) {
    const value = options[key];
    if (value !== undefined && (!Number.isFinite(value) || value < 0 || (key === 'seed' && (!Number.isInteger(value) || value > 0xffffffff)))) throw new TypeError('Invalid ' + key);
  }
  for (const key of ['ink', 'fill', 'paper'] as const) {
    const value = options[key];
    if (value !== undefined && !/^(#[\da-fA-F]{3}|#[\da-fA-F]{6}|[a-zA-Z]+)$/.test(value)) throw new TypeError('Invalid ' + key);
  }
  if (options.fontFamily !== undefined && (typeof options.fontFamily !== 'string' || /[\u0000-\u001f\u007f]/.test(options.fontFamily))) throw new TypeError('Invalid fontFamily');
  const active = Object.values(options).some(value => value !== undefined);
  const embedFont = galleryFont.test(options.fontFamily ?? '');
  return Object.freeze({ ...options, styleSvg: (svg: string, render?: { embedFont?: boolean }) => active ? applyStyle(svg, options, embedFont && render?.embedFont !== false) : svg });
}
export const defaultStyle = createDrawingStyle();
export const sketchStyle = createDrawingStyle({
  fontFamily: 'Gallery Ink, Chalkboard SE, Bradley Hand, Segoe Print, Comic Sans MS, cursive',
  ink: '#20232b', fill: '#e2edff', paper: '#ffffff', strokeWidth: 2, roughness: 1.2, seed: 7,
});
