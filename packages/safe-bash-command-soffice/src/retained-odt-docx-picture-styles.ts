import { IntegerTable, type PagedStorage } from "@poe-code/safe-fs/storage";
import type { RetainedXml } from "@poe-code/office-xml";
import { OfficeXml, SpanMap, type OfficeElement } from "./retained-office-xml.js";
import { odtLength } from "./odt-length.js";
import { retainXmlText } from "./retained-xml-text.js";

/** Body pictures use content.xml automatic styles, not styles.xml automatic styles. */
export async function retainOdtDocxPictureStyles(xml: RetainedXml, storage: PagedStorage, signal: AbortSignal) {
  const content = new OfficeXml(xml, storage, signal);
  await content.retain();
  const styles = new SpanMap(storage, signal), frames = new IntegerTable(storage), pages = new IntegerTable(storage);
  const attribute = async (element: OfficeElement, name: string) => {
    let range;
    if (name.includes(":")) {
      // style:shadow is a Writer frame property; draw:shadow is a Draw effect.
      let matches = false;
      for (let index = element.first + 1; index < element.open; index++) {
        const token = await content.token(index);
        if (token.kind === "attribute-name") {
          let qualified = "";
          if (token.range.length === name.length) for await (const bytes of xml.read(token.range)) qualified += new TextDecoder().decode(bytes);
          matches = qualified === name;
        } else if (token.kind === "attribute-value" && matches) {range = token.range; break;}
      }
    } else range = await content.attribute(element, name);
    if (!range) return undefined;
    if (range.length > 4096) throw new Error("Invalid ODT image attribute");
    return retainXmlText(storage, xml.value(range, true), signal, false);
  };
  for await (const automatic of content.elements(0, content.count, ["automatic-styles"])) {
    for await (const style of content.elements(automatic.open + 1, automatic.end, ["style"], true)) {
      const family = await attribute(style, "family"), name = await attribute(style, "name");
      if (!family || !name || new TextDecoder().decode(await storage.read(family.position, family.size)) !== "graphic") continue;
      for await (const properties of content.elements(style.open + 1, style.end, ["graphic-properties"], true)) {
        const mirror = await attribute(properties, "mirror");
        const bytes = new Uint8Array(120), view = new DataView(bytes.buffer);
        view.setFloat64(0, Number(!!mirror && new TextDecoder().decode(await storage.read(mirror.position, mirror.size)) === "horizontal"));
        const margin = await attribute(properties, "margin"), padding = await attribute(properties, "padding");
        for (const [index, side] of ["left", "top", "right", "bottom"].entries()) {
          const span = await attribute(properties, `margin-${side}`) ?? margin;
          if (span) view.setFloat64((index + 1) * 8, Math.round(odtLength(new TextDecoder().decode(await storage.read(span.position, span.size))) * 20));
        }
        for (const [index, side] of ["left", "top", "right", "bottom"].entries()) {
          const span = await attribute(properties, `padding-${side}`) ?? padding;
          if (span) view.setFloat64((index + 5) * 8, Math.max(0, Math.round(odtLength(new TextDecoder().decode(await storage.read(span.position, span.size))) * 20)));
        }
        const shadow = await attribute(properties, "style:shadow");
        if (shadow) {
          const value = new TextDecoder().decode(await storage.read(shadow.position, shadow.size)).trim();
          if (value !== "none") {
            const tokens = value.replaceAll("\t", " ").replaceAll("\n", " ").replaceAll("\r", " ").split(" ").filter(Boolean);
            const color = tokens.find(token => token.startsWith("#")) ?? "#808080";
            const offsets = tokens.filter(token => !token.startsWith("#"));
            if (offsets.length !== 2 || color.length !== 7 || [...color.slice(1)].some(c => !"0123456789abcdefABCDEF".includes(c))) throw new Error("Invalid ODT frame shadow");
            // Writer averages absolute hundredth-mm offsets, then stores one twip width.
            const [x, y] = offsets.map(token => odtLength(token));
            const width = Math.round(Math.trunc((Math.round(Math.abs(x!) * 2540 / 72) + Math.round(Math.abs(y!) * 2540 / 72)) / 2) * 72 / 127);
            if (!Number.isSafeInteger(width) || width > 32767) throw new Error("Invalid ODT frame shadow width");
            view.setFloat64(72, width);
            view.setFloat64(80, x! < 0 ? y! < 0 ? 13500000 : 8100000 : y! < 0 ? 18900000 : 2700000);
            view.setFloat64(88, Number.parseInt(color.slice(1), 16));
            const opacity = await attribute(properties, "draw:shadow-opacity");
            const percent = opacity ? new TextDecoder().decode(await storage.read(opacity.position, opacity.size)).trim() : "100%";
            const amount = percent.endsWith("%") && percent.slice(0, -1).trim() ? Number(percent.slice(0, -1)) : NaN;
            if (!Number.isFinite(amount) || amount < 0 || amount > 100) throw new Error("Invalid ODT frame shadow opacity");
            // Saved DrawingML truncates alpha percent after eight-bit transparency.
            const alpha = 255 - Math.round((100 - amount) * 255 / 100);
            view.setFloat64(96, alpha === 255 ? 100000 : Math.trunc(alpha / 2.55) * 1000);
          }
        }
        // Parentless automatic graphic styles identify Draw pictures. Their effects
        // retain editable metadata without reserving Writer frame space.
        if (!(await attribute(style, "parent-style-name"))?.size) {
          const value = async (name: string) => {
            const span = await attribute(properties, name);
            return span && new TextDecoder().decode(await storage.read(span.position, span.size));
          };
          let effects = "";
          const glow = await value("loext:glow-radius");
          if (glow) {
            // Draw imports lengths as hundredths of a millimetre before EMU export.
            const points = odtLength(glow), radius = Math.round(points * 2540 / 72) * 360;
            if (points < 0 || !Number.isSafeInteger(radius) || radius > 27273042316900) throw new Error("Invalid ODT glow radius");
            if (radius) {
              const color = (await value("loext:glow-color") ?? "#000000").toLowerCase();
              if (color.length !== 7 || color[0] !== "#" || [...color.slice(1)].some(c => !"0123456789abcdef".includes(c))) throw new Error("Invalid ODT glow color");
              const transparency = await value("loext:glow-transparency") ?? "0%";
              const percent = Number(transparency.slice(0, -1));
              if (!transparency.endsWith("%") || !transparency.slice(0, -1).trim() || !Number.isFinite(percent) || percent < 0 || percent > 100) throw new Error("Invalid ODT glow transparency");
              const alpha = (100 - Math.round(percent)) * 1000;
              effects += `<a:glow rad="${radius}"><a:srgbClr val="${color.slice(1)}">${alpha === 100000 ? "" : `<a:alpha val="${alpha}"/>`}</a:srgbClr></a:glow>`;
            }
          }
          if (await value("draw:shadow") === "visible") {
            const blur = odtLength(await value("shadow-blur") ?? "0pt");
            // Draw stores the blur radius in hundredths of a millimeter before EMU export.
            const blurRadius = Math.round(blur * 2540 / 72) * 360;
            if (blur < 0 || !Number.isSafeInteger(blurRadius) || blurRadius > 27273042316900) throw new Error("Invalid ODT shadow blur radius");
            const offsets = [];
            for (const axis of ["x", "y"]) {
              const points = odtLength(await value(`draw:shadow-offset-${axis}`) ?? "0pt");
              offsets.push(Math.sign(points) * Math.round(Math.abs(points) * 2540 / 72));
            }
            const distance = Math.trunc(Math.hypot(offsets[0]!, offsets[1]!) * 360);
            if (!Number.isSafeInteger(distance) || distance > 2147483647) throw new Error("Invalid ODT shadow offset");
            const direction = (Math.trunc(Math.atan2(offsets[1]!, offsets[0]!) * 10800000 / Math.PI) + 21600000) % 21600000;
            const color = (await value("draw:shadow-color") ?? "#808080").toLowerCase();
            if (color.length !== 7 || color[0] !== "#" || [...color.slice(1)].some(c => !"0123456789abcdef".includes(c))) throw new Error("Invalid ODT shadow color");
            const opacity = await value("draw:shadow-opacity") ?? "100%";
            const percent = Number(opacity.slice(0, -1));
            if (!opacity.endsWith("%") || !Number.isFinite(percent) || percent < 0 || percent > 100) throw new Error("Invalid ODT shadow opacity");
            const alpha = Math.round(percent) * 1000;
            effects += `<a:outerShdw dist="${distance}" dir="${direction}" blurRad="${blurRadius}" rotWithShape="0"><a:srgbClr val="${color.slice(1)}">${alpha === 100000 ? "" : `<a:alpha val="${alpha}"/>`}</a:srgbClr></a:outerShdw>`;
          }
          const softEdge = await value("softedge-radius");
          if (softEdge !== undefined) {
            const points = odtLength(softEdge);
            // Draw stores effect radii in hundredths of a millimeter before EMU export.
            const radius = Math.round(points * 2540 / 72) * 360;
            if (points < 0 || !Number.isSafeInteger(radius) || radius > 27273042316900) throw new Error("Invalid ODT soft-edge radius");
            if (radius) effects += `<a:softEdge rad="${radius}"/>`;
          }
          if (effects) {
            const effect = new TextEncoder().encode(`<a:effectLst>${effects}</a:effectLst>`);
            view.setFloat64(104, await storage.append(effect));
            view.setFloat64(112, effect.length);
          }
        }
        await styles.set(name, {position: await storage.append(bytes), size: bytes.length});
      }
    }
  }
  for await (const frame of content.elements(0, content.count, ["frame"], true)) {
    const anchor = await attribute(frame, "anchor-type");
    if (anchor && new TextDecoder().decode(await storage.read(anchor.position, anchor.size)) === "page") {
      const target = await attribute(frame, "anchor-page-number");
      if (target) {
        const page = Number(new TextDecoder().decode(await storage.read(target.position, target.size)));
        if (!Number.isSafeInteger(page) || page < 1) throw new Error("Invalid ODT image anchor page number");
        await pages.set(BigInt(frame.name.start), BigInt(page));
      }
    }
    const name = await attribute(frame, "style-name");
    const style = name && await styles.get(name);
    if (style) await frames.set(BigInt(frame.name.start), BigInt(style.position));
  }
  return {frames, pages};
}
