import { docxFontFamilies } from './docx-run-font.js';
import { OfficeXml, type OfficeElement } from './retained-office-xml.js';

async function attribute(index: OfficeXml, element: OfficeElement, name: string) {
  const range = await index.attribute(element, name);
  if (!range) return undefined;
  if (range.length > (name === 'typeface' ? 1024 : 64)) throw new Error('Invalid PPTX text style property');
  let value = '';
  for await (const bytes of index.xml.value(range, true)) value += new TextDecoder().decode(bytes);
  return value;
}
async function rgb(index: OfficeXml, element: OfficeElement, name = 'val') {
  const value = await attribute(index, element, name);
  if (value?.length !== 6 || !Array.from(value).every(char => '0123456789abcdefABCDEF'.includes(char)))
    throw new Error('Invalid PPTX text color');
  return parseInt(value, 16);
}

/** Resolve Latin fonts and text paint through the same retained style hierarchy. */
export async function pptxTextStyles(slide: OfficeXml, layout: OfficeXml | undefined, master: OfficeXml | undefined,
  presentation: OfficeXml | undefined, theme: OfficeXml | undefined) {
  // DrawingML defines exactly twelve theme slots, irrespective of input size.
  const slots = ['dk1', 'lt1', 'dk2', 'lt2', 'accent1', 'accent2', 'accent3', 'accent4', 'accent5', 'accent6', 'hlink', 'folHlink'];
  const palette = new Map<string, number>(), mapping = new Map<string, string>();
  if (theme) for await (const scheme of theme.elements(0, theme.count, ['clrScheme'])) {
    for await (const slot of theme.elements(scheme.open + 1, scheme.end, slots)) {
      for await (const color of theme.elements(slot.open + 1, slot.end, ['srgbClr', 'sysClr'], true)) {
        palette.set(await theme.name(slot.name), await rgb(theme, color, await theme.name(color.name) === 'sysClr' ? 'lastClr' : 'val'));
        break;
      }
    }
    break;
  }
  // Only the two Latin theme faces are retained in memory, with bounded names.
  const fonts: {major?: string | undefined; minor?: string | undefined} = {};
  if (theme) for await (const scheme of theme.elements(0, theme.count, ['fontScheme'])) {
    for (const kind of ['major', 'minor'] as const) {
      for await (const face of theme.elements(scheme.open + 1, scheme.end, [kind + 'Font'])) {
        for await (const latin of theme.elements(face.open + 1, face.end, ['latin'], true)) {
          fonts[kind] = await attribute(theme, latin, 'typeface');
          break;
        }
        break;
      }
    }
    break;
  }
  const family = (name: string | undefined) => {
    if (name === '+mn-lt') name = fonts.minor;
    else if (name === '+mj-lt') name = fonts.major;
    name = name?.trim().toLowerCase();
    if (name === 'courier new' || name === 'courier') return docxFontFamilies.indexOf('Courier');
    if (name === 'times new roman' || name === 'times-roman' || name === 'liberation serif') return docxFontFamilies.indexOf('Times-Roman');
    return name === 'calibri' || name === 'carlito' ? docxFontFamilies.indexOf('Carlito') : 0;
  };
  const font = async (index: OfficeXml, properties: OfficeElement): Promise<number | undefined> => {
    for await (const latin of index.elements(properties.open + 1, properties.end, ['latin'], true)) {
      const name = await attribute(index, latin, 'typeface');
      if (name) return family(name);
    }
    return undefined;
  };
  if (master) for await (const map of master.elements(0, master.count, ['clrMap'], true)) {
    for (const key of ['bg1', 'tx1', 'bg2', 'tx2', ...slots]) {
      const value = await attribute(master, map, key); if (value) mapping.set(key, value);
    }
    break;
  }
  for (const index of [slide, layout]) {
    if (!index) continue;
    let found = false;
    for await (const map of index.elements(0, index.count, ['overrideClrMapping', 'masterClrMapping'], true)) {
      if (await index.name(map.name) === 'overrideClrMapping') for (const key of ['bg1', 'tx1', 'bg2', 'tx2', ...slots]) {
        const value = await attribute(index, map, key); if (value) mapping.set(key, value);
      }
      found = true; break;
    }
    if (found) break;
  }
  const paintColor = async (index: OfficeXml, paint: OfficeElement): Promise<number | undefined> => {
    const kind = await index.name(paint.name);
    let value: number | undefined;
    if (kind !== 'schemeClr') value = await rgb(index, paint, kind === 'sysClr' ? 'lastClr' : 'val');
    else {
      const key = await attribute(index, paint, 'val');
      if (!key) return undefined;
      const mapped = mapping.get(key) ?? ({tx1:'dk1', tx2:'dk2', bg1:'lt1', bg2:'lt2'} as Record<string, string>)[key] ?? key;
      value = palette.get(mapped);
    }
    if (value === undefined) return undefined;
    let channels = [value >>> 16, (value >>> 8) & 255, value & 255];
    let linear: number[] | undefined;
    let hsl: {hue: number; saturation: number; luminance: number} | undefined;
    const toRgb = () => {
      if (linear) {
        channels = linear.map(channel => Math.trunc(Math.round((channel / 100000) ** (1 / 2.3) * 100000) * 255 / 100000));
        linear = undefined;
      } else if (hsl) {
        const {hue, saturation, luminance} = hsl;
        const sector = hue / 3600000;
        const base = sector <= 1 ? [1, sector, 0] : sector <= 2 ? [2-sector, 1, 0]
          : sector <= 3 ? [0, 1, sector-2] : sector <= 4 ? [0, 4-sector, 1]
          : sector <= 5 ? [sector-4, 0, 1] : [1, 0, 6-sector];
        channels = base.map(channel => {
          const saturated = (channel - 0.5) * saturation / 100000 + 0.5;
          const light = luminance / 100000;
          return Math.round((light <= 0.5 ? saturated * 2 * light : 1 - (1 - saturated) * (2 - 2 * light)) * 255);
        });
        hsl = undefined;
      }
    };
    for await (const transform of index.elements(paint.open + 1, paint.end, ['tint', 'shade', 'lumMod', 'lumOff', 'hueOff', 'hueMod', 'satMod', 'satOff'], true)) {
      const name = await index.name(transform.name);
      const raw = (await attribute(index, transform, 'val'))?.trim();
      if (name === 'satOff' && (!raw || !Array.from(raw).every((char, at) =>
        '0123456789'.includes(char) || at === 0 && raw.length > 1 && (char === '-' || char === '+'))))
        throw new Error('Invalid PPTX satOff');
      const amount = Number(raw || undefined);
      if (!Number.isInteger(amount) || amount < (name === 'hueOff' ? -2147483648 : name === 'lumOff' || name === 'satOff' ? -100000 : 0)
        || amount > (name === 'lumMod' || name === 'hueOff' || name === 'hueMod' || name === 'satMod' ? 2147483647 : 100000))
        throw new Error(`Invalid PPTX ${name}`);
      if (name === 'tint' || name === 'shade') {
        // Retain gamma-corrected integer components and authored tint/shade order.
        if (!linear) {
          toRgb();
          linear = channels.map(channel => Math.round((Math.trunc(channel * 100000 / 255) / 100000) ** 2.3 * 100000));
        }
        for (let channel = 0; channel < 3; channel++)
          linear[channel] = Math.trunc(name === 'shade' ? linear[channel]! * (amount / 100000)
            : 100000 - (100000 - linear[channel]!) * (amount / 100000));
      } else {
        if (!hsl) {
          toRgb();
          const [r, g, b] = channels.map(channel => channel / 255) as [number, number, number];
          const min = Math.min(r,g,b), max = Math.max(r,g,b), delta = max-min;
          const luminance = Math.round((min+max) / 2 * 100000);
          const hue = delta === 0 ? 0 : max === r ? ((g-b) / delta * 60 + 360)
            : max === g ? ((b-r) / delta * 60 + 120) : ((r-g) / delta * 60 + 240);
          hsl = {hue:Math.round(hue * 60000) % 21600000, luminance,
            saturation:luminance === 0 || luminance === 100000 ? 0
              : Math.round(delta / (luminance <= 50000 ? min+max : 2-max-min) * 100000)};
        }
        if (name === 'hueOff') {
          // Keep overflow policy unchanged; only apply offsets within the hue range.
          const hue = hsl.hue + amount;
          if (hue >= 0 && hue < 21600000) hsl.hue = hue;
          continue;
        }
        // Retain integer HSL components through authored transform order.
        if (name === 'hueMod') hsl.hue = Math.min(21600000, Math.trunc(hsl.hue * amount / 100000));
        else if (name === 'satMod') hsl.saturation = Math.min(100000, Math.trunc(hsl.saturation * amount / 100000));
        else if (name === 'satOff') hsl.saturation = Math.max(0, Math.min(100000, hsl.saturation + amount));
        else {
          hsl.luminance = name === 'lumOff' ? Math.max(0, Math.min(100000, hsl.luminance + amount))
            : Math.min(100000, Math.trunc(hsl.luminance * amount / 100000));
          // Reaching black/white permanently removes saturation.
          if (hsl.luminance === 0 || hsl.luminance === 100000) hsl.saturation = 0;
        }
      }
    }
    toRgb();
    return (channels[0]! << 16) | (channels[1]! << 8) | channels[2]!;
  };
  const color = async (index: OfficeXml, properties: OfficeElement): Promise<number | undefined> => {
    for await (const fill of index.elements(properties.open + 1, properties.end, ['solidFill'])) {
      for await (const paint of index.elements(fill.open + 1, fill.end, ['srgbClr', 'sysClr', 'schemeClr'], true))
        return paintColor(index, paint);
    }
    return undefined;
  };
  const alignment = async (index: OfficeXml, properties: OfficeElement) => {
    const value = await attribute(index, properties, 'algn');
    return value === undefined ? undefined : value === 'ctr' ? 0.5 : value === 'r' ? 1 : 0;
  };
  const listProperty = async (index: OfficeXml, style: OfficeElement, level: number, kind: 'color' | 'font' | 'alignment') => {
    for (const name of [`lvl${level + 1}pPr`, 'defPPr']) {
      for await (const paragraph of index.elements(style.open + 1, style.end, [name], true)) {
        if (kind === 'alignment') {
          const value = await alignment(index, paragraph); if (value !== undefined) return value;
          continue;
        }
        for await (const defaults of index.elements(paragraph.open + 1, paragraph.end, ['defRPr'])) {
          const paint = await (kind === 'font' ? font : color)(index, defaults); if (paint !== undefined) return paint;
        }
      }
    }
    return undefined;
  };
  const placeholder = async (index: OfficeXml, shape: OfficeElement) => {
    for await (const ph of index.elements(shape.open + 1, shape.end, ['ph'], true))
      return {type: await attribute(index, ph, 'type') ?? 'obj', idx: await attribute(index, ph, 'idx') ?? '0'};
    return undefined;
  };
  const shapeProperty = async (index: OfficeXml, shape: OfficeElement, level: number, kind: 'color' | 'font' | 'alignment') => {
    for await (const style of index.elements(shape.open + 1, shape.end, ['lstStyle'])) {
      const paint = await listProperty(index, style, level, kind); if (paint !== undefined) return paint;
    }
    if (kind === 'alignment') return undefined;
    for await (const style of index.elements(shape.open + 1, shape.end, ['style'])) {
      for await (const font of index.elements(style.open + 1, style.end, ['fontRef'], true)) {
        if (kind === 'font') {
          const selected = await attribute(index, font, 'idx');
          if (selected === 'major' || selected === 'minor') return family(fonts[selected]);
          continue;
        }
        // fontRef contains a color directly, unlike run properties' solidFill.
        for await (const paint of index.elements(font.open + 1, font.end, ['srgbClr', 'sysClr', 'schemeClr'], true))
          return paintColor(index, paint);
      }
    }
    return undefined;
  };
  const defaultProperty = async (kind: 'color' | 'font' | 'alignment', index: OfficeXml, paragraph: OfficeElement, shape?: OfficeElement) => {
    let level = 0;
    for await (const properties of index.elements(paragraph.open + 1, paragraph.end, ['pPr'], true)) {
      level = Number(await attribute(index, properties, 'lvl') ?? 0);
      if (!Number.isInteger(level) || level < 0 || level > 8) throw new Error('Invalid PPTX list level');
      if (kind === 'alignment') {
        const value = await alignment(index, properties); if (value !== undefined) return value;
        break;
      }
      for await (const defaults of index.elements(properties.open + 1, properties.end, ['defRPr'])) {
        const paint = await (kind === 'font' ? font : color)(index, defaults); if (paint !== undefined) return paint;
      }
      break;
    }
    let ph = shape ? await placeholder(index, shape) : undefined;
    if (shape) {
      const paint = await shapeProperty(index, shape, level, kind); if (paint !== undefined) return paint;
      for (const parent of index === slide ? [layout, master] : index === layout ? [master] : []) {
        if (!parent || !ph) continue;
        for await (const candidate of parent.elements(0, parent.count, ['sp'])) {
          const inherited = await placeholder(parent, candidate);
          if (!inherited || (parent === layout ? inherited.idx !== ph.idx : inherited.type !== ph.type)) continue;
          ph = inherited;
          for await (const properties of parent.elements(candidate.open + 1, candidate.end, ['pPr'], true)) {
            if (Number(await attribute(parent, properties, 'lvl') ?? 0) !== level) continue;
            if (kind === 'alignment') {
              const value = await alignment(parent, properties); if (value !== undefined) return value;
              break;
            }
            for await (const defaults of parent.elements(properties.open + 1, properties.end, ['defRPr'])) {
              const paint = await (kind === 'font' ? font : color)(parent, defaults); if (paint !== undefined) return paint;
            }
            break;
          }
          const paint = await shapeProperty(parent, candidate, level, kind); if (paint !== undefined) return paint;
          break;
        }
      }
    }
    if (master) {
      const styleKind = ph?.type === 'title' || ph?.type === 'ctrTitle' ? 'titleStyle' : ph?.type === 'body' || ph?.type === 'obj' ? 'bodyStyle' : 'otherStyle';
      for await (const styles of master.elements(0, master.count, ['txStyles'])) {
        for await (const style of master.elements(styles.open + 1, styles.end, [styleKind])) {
          const paint = await listProperty(master, style, level, kind); if (paint !== undefined) return paint;
        }
      }
    }
    if (presentation) for await (const style of presentation.elements(0, presentation.count, ['defaultTextStyle'])) {
      const paint = await listProperty(presentation, style, level, kind); if (paint !== undefined) return paint;
    }
    return 0;
  };
  return {color, paintColor, font, defaultProperty, fonts};
}
