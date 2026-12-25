import { MermaidError, type DiagramStyle } from "./contracts.js";
import { parseCssColor } from "./theme.js";

export function parseDiagramStyle(source: string): DiagramStyle {
  const result: { fill?: string; stroke?: string; color?: string; fontWeight?: number; strokeWidth?: number; fontSize?: number; strokeOpacity?: number; fillOpacity?: number; strokeDasharray?: string; opacity?: number; fontStyle?: DiagramStyle["fontStyle"] } = {};
  let start = 0, depth = 0;
  const declarations: string[] = [];
  for (let index = 0; index <= source.length; index++) {
    if (source[index] === '(') depth++;
    if (source[index] === ')') depth--;
    if (index === source.length || source[index] === ',' && depth === 0) { declarations.push(source.slice(start, index)); start = index + 1; }
  }
  for (const declaration of declarations) {
    const colon = declaration.indexOf(':');
    if (colon < 0) continue;
    const name = declaration.slice(0, colon).trim(), value = declaration.slice(colon + 1).trim();
    if (name === 'fill' || name === 'stroke' || name === 'color') { parseCssColor(value); result[name] = value; }
    if (name === 'opacity' || name === 'stroke-opacity') {
      const raw = value.endsWith('%') ? value.slice(0, -1) : value;
      const opacity = Number(raw) / (value.endsWith('%') ? 100 : 1);
      if (!raw.trim() || !Number.isFinite(opacity)) throw new MermaidError('E_SYNTAX', 'Invalid opacity');
      result[name === 'opacity' ? 'opacity' : 'strokeOpacity'] = Math.max(0, Math.min(1, opacity));
    }
    if (name === 'stroke-dasharray') {
      if (value !== 'none') {
        const lengths = value.split(/\s+/u);
        if (!value || lengths.length > 10000 || lengths.some(length => {
          const token = length.endsWith('px') ? length.slice(0, -2) : length;
          const number = Number(token);
          return !token || [...token].some(char => !'0123456789.+-eE'.includes(char)) || !Number.isFinite(number) || number < 0;
        })) throw new MermaidError('E_SYNTAX', 'Invalid stroke dasharray');
      }
      result.strokeDasharray = value;
    }
    if (name === 'fill-opacity') {
      const raw = value.endsWith('%') ? value.slice(0, -1) : value;
      const opacity = Number(raw) / (value.endsWith('%') ? 100 : 1);
      if (!raw || [...raw].some(char => !'0123456789.eE+-'.includes(char)) || !Number.isFinite(opacity)) {
        throw new MermaidError('E_SYNTAX', 'Invalid fill opacity');
      }
      result.fillOpacity = Math.max(0, Math.min(1, opacity));
    }
    if (name === 'font-size') {
      const token = value.endsWith('px') ? value.slice(0, -2) : value;
      const size = Number(token);
      if (!token || [...token].some(char => !'0123456789.+-eE'.includes(char)) || !Number.isFinite(size) || size < 0) {
        throw new MermaidError('E_SYNTAX', 'Invalid font size');
      }
      if (size > Number.MAX_SAFE_INTEGER) throw new MermaidError('E_LIMIT', 'Font size exceeds coordinate precision');
      result.fontSize = size;
    }
    if (name === 'font-style') {
      if (value !== 'normal' && value !== 'italic' && value !== 'oblique') throw new MermaidError('E_SYNTAX', 'Invalid font style');
      result.fontStyle = value;
    }
    if (name === 'font-weight') {
      const weight = value.toLowerCase() === 'normal' ? 400 : value.toLowerCase() === 'bold' ? 700 : [...value].every(char => '0123456789.+-eE'.includes(char)) ? Number(value) : NaN;
      if (!Number.isFinite(weight) || weight < 1 || weight > 1000) throw new MermaidError('E_SYNTAX', 'Invalid font weight');
      result.fontWeight = weight;
    }
    if (name === 'stroke-width') {
      const width = Number(value.endsWith('px') ? value.slice(0, -2) : value);
      if (!Number.isFinite(width) || width < 0) throw new MermaidError('E_SYNTAX', 'Invalid stroke width');
      result.strokeWidth = width;
    }
  }
  return result;
}

export function interactionHref(source: string): string | undefined {
  let text = source.trim();
  if (text.startsWith('callback ') || text.startsWith('call ')) return undefined;
  if (text.startsWith('href ')) text = text.slice(5).trim();
  if (text[0] !== '"' && text[0] !== "'") return undefined;
  const quote = text[0];
  let end = 1;
  while (end < text.length && !(text[end] === quote && text[end - 1] !== '\\')) end++;
  if (end === text.length) throw new MermaidError('E_SYNTAX', 'Unclosed link URL');
  const href = text.slice(1, end);
  const colon = href.indexOf(':');
  if (colon >= 0 && !['https', 'http', 'mailto'].includes(href.slice(0, colon).toLowerCase())) throw new MermaidError('E_UNSUPPORTED', 'Unsupported link URL scheme');
  return href;
}
