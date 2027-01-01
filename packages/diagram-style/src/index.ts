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
  readonly styleSvg: (svg: string) => string;
}

type Attribute = { name: string; value: string; start: number; end: number };
type Frame = { name: string; outputName: string; protected: boolean; fill?: string };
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

function applyStyle(svg: string, style: DrawingStyleOptions): string {
  let state = (style.seed ?? 7) >>> 0;
  const roughness = style.roughness ?? 0;
  const frames: Frame[] = [];
  const output: string[] = [];
  let cursor = 0;
  const bowed = (points: number[][], close: boolean): string => {
    let d = `M ${format(points[0][0])} ${format(points[0][1])}`;
    const count = points.length + (close ? 1 : 0);
    for (let i = 1; i < count; i++) {
      const a = points[i - 1];
      const b = points[i % points.length];
      const dx = b[0] - a[0], dy = b[1] - a[1];
      const length = Math.hypot(dx, dy);
      state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
      const bend = (state / 4294967296 - 0.5) * 2 * Math.min(length * 0.04, roughness * 1.5);
      const x = (a[0] + b[0]) / 2 - (length ? dy / length * bend : 0);
      const y = (a[1] + b[1]) / 2 + (length ? dx / length * bend : 0);
      d += ` Q ${format(x)} ${format(y)} ${format(b[0])} ${format(b[1])}`;
    }
    return d + (close ? ' Z' : '');
  };
  while (cursor < svg.length) {
    const start = svg.indexOf('<', cursor);
    if (start < 0) { output.push(svg.slice(cursor)); break; }
    output.push(svg.slice(cursor, start));
    let end: number;
    if (svg.startsWith('<!--', start) || svg.startsWith('<![CDATA[', start)) {
      const marker = svg.startsWith('<!--', start) ? '-->' : ']]>';
      end = svg.indexOf(marker, start + 4);
      if (end < 0) return svg;
      cursor = end + marker.length;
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
    const parent = frames[frames.length - 1];
    const protectedTag = !!parent?.protected || values.has('pointer-events') || values.get('fill') === 'transparent' || values.get('stroke') === 'transparent' || ['title', 'desc', 'defs', 'style', 'script', 'metadata', 'clipPath', 'mask', 'symbol', 'foreignObject', 'marker', 'pattern'].includes(name);
    const selfClosing = tag[tag.length - 2] === '/';
    const inheritedFill = values.get('fill') ?? parent?.fill;
    let outputName = name;
    if (protectedTag) output.push(tag);
    else {
      const changes = new Map<string, string>();
      const removed = new Set<string>();
      const add = (key: string, value: string | undefined) => { if (value !== undefined && !values.has(key)) changes.set(key, value); };
      if (name === 'svg') {
        add('font-family', style.fontFamily);
        add('stroke', style.ink);
        add('fill', style.fill);
        if (style.paper && !values.has('style')) add('style', 'background-color:' + style.paper);
      }
      if (style.fontFamily && ['arial', 'sans-serif', 'serif', 'ui-sans-serif', 'trebuchet ms', 'times', 'times new roman'].includes((values.get('font-family') ?? '').toLowerCase())) changes.set('font-family', style.fontFamily);
      if (style.ink) {
        const stroke = values.get('stroke');
        if (stroke && inkColors.has(stroke.toLowerCase())) changes.set('stroke', style.ink);
        const fill = values.get('fill');
        if (name === 'text' || name === 'tspan') {
          if (!inheritedFill || inkColors.has(inheritedFill.toLowerCase())) changes.set('fill', style.ink);
          add('stroke', 'none');
        } else if (fill && inkColors.has(fill.toLowerCase()) && name === 'path') changes.set('fill', style.ink);
      }
      if (style.fill && name !== 'text' && name !== 'tspan') {
        const fill = values.get('fill');
        if (fill && fillColors.has(fill.toLowerCase())) changes.set('fill', style.fill);
      }
      if (style.strokeWidth !== undefined && name === 'svg') add('stroke-width', String(style.strokeWidth));
      if (roughness > 0) {
        if (name === 'svg') {
          add('stroke-linejoin', 'round');
          add('stroke-linecap', 'round');
        }
        const number = (key: string, fallback = 0) => {
          const value = values.get(key);
          return value === undefined ? fallback : value.trim() === '' ? NaN : Number(value);
        };
        let points: number[][] | undefined;
        let close = false;
        let geometry: string[] = [];
        if (name === 'line') {
          points = [[number('x1'), number('y1')], [number('x2'), number('y2')]];
          geometry = ['x1', 'y1', 'x2', 'y2'];
        } else if (name === 'rect' && !values.has('rx') && !values.has('ry')) {
          const x = number('x'), y = number('y'), w = number('width', NaN), h = number('height', NaN);
          if (w > 0 && h > 0) points = [[x, y], [x + w, y], [x + w, y + h], [x, y + h]];
          close = true;
          geometry = ['x', 'y', 'width', 'height'];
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
        if (!values.has('class') && !values.has('style') && points?.every(p => p.every(v => Number.isFinite(v) && Math.abs(v) <= 1e9))) {
          outputName = 'path';
          for (const key of geometry) removed.add(key);
          changes.set('d', bowed(points, close));
          if (name === 'line') changes.set('fill', 'none');
        }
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
    if (!selfClosing) frames.push({ name, outputName, protected: protectedTag, fill: inheritedFill });
  }
  return frames.length ? svg : output.join('');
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
  return Object.freeze({ ...options, styleSvg: (svg: string) => active ? applyStyle(svg, options) : svg });
}
export const defaultStyle = createDrawingStyle();
export const sketchStyle = createDrawingStyle({
  fontFamily: 'Chalkboard SE, Bradley Hand, Segoe Print, Comic Sans MS, cursive',
  ink: '#20232b', fill: '#e2edff', paper: '#fffdf7', strokeWidth: 2, roughness: 1.2, seed: 7,
});
