import { OfficeXml, type OfficeElement } from './retained-office-xml.js';

async function attribute(index: OfficeXml, element: OfficeElement, name: string) {
  const range = await index.attribute(element, name);
  if (!range) return undefined;
  if (range.length > 64) throw new Error('Invalid PPTX text color property');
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

/** Resolve only text paint; geometry, fonts and shape fills keep their own paths. */
export async function pptxTextColors(slide: OfficeXml, layout: OfficeXml | undefined, master: OfficeXml | undefined,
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
    if (kind !== 'schemeClr') return rgb(index, paint, kind === 'sysClr' ? 'lastClr' : 'val');
    const key = await attribute(index, paint, 'val');
    if (!key) return undefined;
    const mapped = mapping.get(key) ?? ({tx1:'dk1', tx2:'dk2', bg1:'lt1', bg2:'lt2'} as Record<string, string>)[key] ?? key;
    return palette.get(mapped);
  };
  const color = async (index: OfficeXml, properties: OfficeElement): Promise<number | undefined> => {
    for await (const fill of index.elements(properties.open + 1, properties.end, ['solidFill'])) {
      for await (const paint of index.elements(fill.open + 1, fill.end, ['srgbClr', 'sysClr', 'schemeClr'], true))
        return paintColor(index, paint);
    }
    return undefined;
  };
  const listColor = async (index: OfficeXml, style: OfficeElement, level: number) => {
    for (const name of [`lvl${level + 1}pPr`, 'defPPr']) {
      for await (const paragraph of index.elements(style.open + 1, style.end, [name])) {
        for await (const defaults of index.elements(paragraph.open + 1, paragraph.end, ['defRPr'])) {
          const paint = await color(index, defaults); if (paint !== undefined) return paint;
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
  const shapeColor = async (index: OfficeXml, shape: OfficeElement, level: number) => {
    for await (const style of index.elements(shape.open + 1, shape.end, ['lstStyle'])) {
      const paint = await listColor(index, style, level); if (paint !== undefined) return paint;
    }
    for await (const style of index.elements(shape.open + 1, shape.end, ['style'])) {
      for await (const font of index.elements(style.open + 1, style.end, ['fontRef'])) {
        // fontRef contains a color directly, unlike run properties' solidFill.
        for await (const paint of index.elements(font.open + 1, font.end, ['srgbClr', 'sysClr', 'schemeClr'], true))
          return paintColor(index, paint);
      }
    }
    return undefined;
  };
  const defaultColor = async (index: OfficeXml, paragraph: OfficeElement, shape?: OfficeElement) => {
    let level = 0;
    for await (const properties of index.elements(paragraph.open + 1, paragraph.end, ['pPr'], true)) {
      level = Number(await attribute(index, properties, 'lvl') ?? 0);
      if (!Number.isInteger(level) || level < 0 || level > 8) throw new Error('Invalid PPTX list level');
      for await (const defaults of index.elements(properties.open + 1, properties.end, ['defRPr'])) {
        const paint = await color(index, defaults); if (paint !== undefined) return paint;
      }
      break;
    }
    let ph = shape ? await placeholder(index, shape) : undefined;
    if (shape) {
      const paint = await shapeColor(index, shape, level); if (paint !== undefined) return paint;
      for (const parent of index === slide ? [layout, master] : index === layout ? [master] : []) {
        if (!parent || !ph) continue;
        for await (const candidate of parent.elements(0, parent.count, ['sp'])) {
          const inherited = await placeholder(parent, candidate);
          if (!inherited || (parent === layout ? inherited.idx !== ph.idx : inherited.type !== ph.type)) continue;
          ph = inherited;
          for await (const properties of parent.elements(candidate.open + 1, candidate.end, ['pPr'])) {
            if (Number(await attribute(parent, properties, 'lvl') ?? 0) !== level) continue;
            for await (const defaults of parent.elements(properties.open + 1, properties.end, ['defRPr'])) {
              const paint = await color(parent, defaults); if (paint !== undefined) return paint;
            }
            break;
          }
          const paint = await shapeColor(parent, candidate, level); if (paint !== undefined) return paint;
          break;
        }
      }
    }
    if (master) {
      const kind = ph?.type === 'title' || ph?.type === 'ctrTitle' ? 'titleStyle' : ph?.type === 'body' || ph?.type === 'obj' ? 'bodyStyle' : 'otherStyle';
      for await (const styles of master.elements(0, master.count, ['txStyles'])) {
        for await (const style of master.elements(styles.open + 1, styles.end, [kind])) {
          const paint = await listColor(master, style, level); if (paint !== undefined) return paint;
        }
      }
    }
    if (presentation) for await (const style of presentation.elements(0, presentation.count, ['defaultTextStyle'])) {
      const paint = await listColor(presentation, style, level); if (paint !== undefined) return paint;
    }
    return 0;
  };
  return {color, defaultColor};
}
