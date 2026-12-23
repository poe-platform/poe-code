import type {DocxStories} from "./docx-stories.js";

export function odtColumnProperties(stories: Pick<DocxStories, "columnCount" | "columnGap" | "columns" | "balanceColumns" | "columnSeparator">): string {
  const count = stories.columnCount!, columns = stories.columns;
  let properties = `<style:section-properties text:dont-balance-text-columns="${!stories.balanceColumns}"><style:columns fo:column-count="${count}"${columns ? "" : ` fo:column-gap="${stories.columnGap}pt"`}>`;
  if (stories.columnSeparator) properties += '<style:column-sep style:width="0.0008in" style:color="#000000" style:height="100%" style:style="none"/>';
  if (columns) {
    // Writer rounds widths and gaps to hundredths of a millimeter before
    // normalizing the half-gap-inclusive widths to a 65535 integer total.
    const measured = columns.map(column => ({width: Math.round(column.width * 2540 / 72), gap: Math.round(column.gap * 2540 / 72)}));
    const total = measured.reduce((sum, column, index) => sum + column.width + (index + 1 < count ? column.gap : 0), 0);
    const scale = 65535 / total;
    let remaining = 65535;
    for (let index = 0; index < count; index++) {
      const left = index ? Math.floor(measured[index - 1]!.gap / 2) : 0;
      const right = index + 1 < count ? Math.floor(measured[index]!.gap / 2) : 0;
      const width = index + 1 === count ? remaining : Math.floor((measured[index]!.width + left + right) * scale);
      remaining -= width;
      properties += `<style:column style:rel-width="${width}*" fo:start-indent="${left / 100}mm" fo:end-indent="${right / 100}mm"/>`;
    }
  }
  properties += "</style:columns></style:section-properties>";
  return properties;
}
