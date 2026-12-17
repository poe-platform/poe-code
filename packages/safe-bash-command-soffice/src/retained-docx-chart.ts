import { openRetainedXml } from "@poe-code/office-xml";
import type { PagedStorage } from "@poe-code/safe-fs/storage";
import { yieldTurn } from "safe-bash-contracts/yield";
import type { RetainedImage } from "./retained-blocks.js";
import type { RetainedSofficeContext, SofficeSnapshot } from "./retained-input.js";
import { OfficeXml, type OfficeElement } from "./retained-office-xml.js";
import type { RetainedPdf } from "./retained-pdf-storage.js";
import { renderRetainedPptxChart } from "./retained-pptx-chart.js";

/** Word drawings use the same cached DrawingML data as presentation charts. */
export async function renderDocxChart(pdf: RetainedPdf, storage: PagedStorage, image: SofficeSnapshot & Pick<RetainedImage, "chart">,
  placement: {x: number; y: number; width: number; height: number}, context: RetainedSofficeContext): Promise<void> {
  const {signal} = context;
  const open = async (source: SofficeSnapshot) => {
    const xml = await openRetainedXml((async function* () {
      for (let offset = 0; offset < source.size; offset += 16384) {
        await yieldTurn(signal);
        yield new Uint8Array(await storage.read(source.position + offset, Math.min(16384, source.size - offset)));
      }
    })(), {signal, workingStorage: {fs: context.fs, directory: context.cwd}});
    const index = new OfficeXml(xml, storage, signal);
    try { await index.retain(xml.tokens()); return index; }
    catch (error) { await xml.close(); throw error; }
  };
  const accents: (number | undefined)[] = Array(6).fill(undefined);
  const fonts: {major?: string; minor?: string} = {};
  if (image.chart?.theme) {
    const theme = await open(image.chart.theme);
    try {
      const value = async (element: OfficeElement, name: string) => {
        const range = await theme.attribute(element, name);
        if (!range || range.length > 128) throw new Error("Invalid DOCX chart theme value");
        let result = "";
        for await (const bytes of theme.xml.value(range, true)) result += new TextDecoder().decode(bytes);
        return result;
      };
      for (let slot = 0; slot < 6; slot++) {
        for await (const accent of theme.elements(0, theme.count, [`accent${slot + 1}`])) {
          for await (const color of theme.elements(accent.open + 1, accent.end, ["srgbClr", "sysClr"], true)) {
            const rgb = await value(color, await theme.name(color.name) === "sysClr" ? "lastClr" : "val");
            if (rgb.length !== 6 || [...rgb].some(char => !"0123456789abcdefABCDEF".includes(char))) throw new Error("Invalid DOCX chart theme color");
            accents[slot] = parseInt(rgb, 16);
            break;
          }
          break;
        }
      }
      for (const family of ["major", "minor"] as const)
        for await (const scheme of theme.elements(0, theme.count, [`${family}Font`])) {
          for await (const latin of theme.elements(scheme.open + 1, scheme.end, ["latin"])) {
            fonts[family] = await value(latin, "typeface"); break;
          }
          break;
        }
    } finally { await theme.xml.close(); }
  }
  const chart = await open(image);
  try { await renderRetainedPptxChart(pdf, storage, chart, placement, signal, async () => accents, fonts); }
  finally { await chart.xml.close(); }
}
