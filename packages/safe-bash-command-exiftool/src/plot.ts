import type { MetadataTag } from "./png.js";
import type { Resources } from "./resources.js";
import { exiftoolRegistry } from "./registry.js";
import { isNumericShift } from "./shifts.js";

function gridSpacing(nominal: number, increment = false): number {
  const exponent = Math.floor(Math.log10(nominal));
  const digit = Math.floor(nominal / 10 ** exponent);
  return (increment ? digit < 2 ? 2 : digit < 5 ? 5 : 10 : digit < 3 ? digit : digit < 8 ? 5 : 10) * 10 ** exponent;
}

/** One line series per numeric tag, sharing the input-file index and value axes. */
export class Plot {
  readonly series = new Map<string, { index: number; value: number }[]>();
  samples = 0;
  files = 0;
  minimum = Infinity;
  maximum = -Infinity;
  constructor(readonly resources: Resources) {}

  add(tags: readonly MetadataTag[]): void {
    for (const tag of tags) {
      this.resources.admit("work", tag.name.length + tag.value.length * 2 + 1);
      if (!isNumericShift(tag.value)) continue;
      const value = Number(tag.value);
      if (!Number.isFinite(value)) continue;
      this.resources.admit("retained", tag.name.length * 2 + 192);
      let points = this.series.get(tag.name);
      if (!points) { points = []; this.series.set(tag.name, points); }
      points.push({ index: this.files, value });
      this.minimum = Math.min(this.minimum, value);
      this.maximum = Math.max(this.maximum, value);
      this.samples++;
    }
    this.files++;
  }

  render(): string {
    const resources = this.resources;
    if (!this.samples) throw new Error("No numerical data to plot");
    // Fixed axes have at most 100 ticks each. Include fragment strings, point
    // formatting and their arrays before building any of the SVG.
    resources.admit("work", 32768 + this.samples * 256 + this.series.size * 1024);
    resources.admit("retained", 65536 + this.samples * 512 + this.series.size * 2048);
    const left = this.series.size === 1 ? 80 : 60, width = 785 - left;
    const xmax = Math.max(1, this.files - 1);
    const padding = (this.maximum - this.minimum) / 30;
    let min = this.minimum >= 0 && this.minimum < padding ? 0 : this.minimum - padding;
    let max = this.maximum <= 0 && -this.maximum < padding ? 0 : this.maximum + padding;
    if (min === max) { min -= min ? 0.5 : 0; max = min + 1; }
    const dy = gridSpacing((max - min) / 15);
    min = Math.floor(min / dy) * dy;
    max = Math.ceil(max / dy) * dy;
    const dx = gridSpacing(xmax / (20 * width / 725));
    if (![min, max, dy, dx, max - min].every(Number.isFinite) || dy <= 0 || dx <= 0 || max <= min) throw new Error("Plot range exceeds supported precision");
    const round = (value: number): number => Math.round(value * 10) / 10;
    const label = (value: number): string => String(Number(value.toPrecision(6)));
    const yScale = 555 / (max - min), xScale = width / xmax;
    const chunks: string[] = [];
    let length = 0;
    const tagLabel = (name: string): string => {
      resources.admit("work", name.length * 16);
      resources.admit("retained", name.length * 40);
      let escaped = "";
      for (const character of name) {
        const code = character.codePointAt(0)!;
        escaped += code >= 32 && code <= 126 && !"<>&\"'-".includes(character) ? character : "&#" + code + ";";
      }
      return escaped;
    };
    const append = (text: string): void => {
      resources.admit("output", text.length); // Escaped labels and SVG markup are ASCII.
      resources.admit("retained", text.length * 2 + 64);
      chunks.push(text); length += text.length;
    };
    append(`<?xml version="1.0" standalone="no"?>
<!DOCTYPE svg PUBLIC "-//W3C//DTD SVG 20010904//EN" "http://www.w3.org/TR/2001/REC-SVG-20010904/DTD/svg10.dtd">
<svg version="1.1" xmlns="http://www.w3.org/2000/svg" width="800" height="600"
 preserveAspectRatio="xMidYMid meet" viewBox="0 0 800 600">
<title>Plot by ExifTool ${exiftoolRegistry.source.version}</title>
<!-- Definitions -->
<defs>
<clipPath id='plot-area'><rect x='${left - 6}' y='9' width='${width + 12}' height='567'/></clipPath>
</defs>
<style>
  text { fill: black }
</style>
<!-- X axis -->
<g dominant-baseline='hanging' text-anchor='middle'>`);
    if (this.series.size === 1) append(`
<text x='10' y='292.5' transform='rotate(-90,10,292.5)'>${tagLabel(this.series.keys().next().value!)}</text>`);
    let spacing = dx;
    for (let attempt = 0; attempt < 20; attempt++) {
      const last = Math.round(xmax / spacing) * spacing;
      const longest = Math.max(label(last).length, label(last - spacing).length, label(last - 2 * spacing).length);
      if (spacing >= (longest + 1) * 8 * xmax / width) break;
      spacing = gridSpacing(spacing, true);
    }
    let grid = "", lastLine = 0;
    for (let index = 0, x = -dx; index < 100; index++, x += dx) {
      const px = round(left + x * width / xmax);
      if (px < left - 0.5) continue;
      if (px > 785.5) break;
      const labeled = Math.abs(x / spacing - Math.round(x / spacing)) < 0.01;
      if (labeled) append(`
<text x='${px}' y='580'>${label(x)}</text>`);
      if (grid.length - lastLine > 80) { grid += "\n"; lastLine = grid.length; }
      grid += `M${px} 15 v${labeled ? 560 : 555} `;
    }
    append(`
<path stroke='darkgray' stroke-width='0.5' d='\n${grid}'/>
</g>
<!-- Y axis -->
<g dominant-baseline='middle' text-anchor='end'>`);
    grid = ""; lastLine = 0;
    for (let index = 0; index < 100; index++) {
      const y = min + index * dy, py = round(570 - (y - min) * yScale);
      if (py < 14.5) break;
      append(`
<text x='${left - 10}' y='${py}'>${label(y)}</text>`);
      if (grid.length - lastLine > 80) { grid += "\n"; lastLine = grid.length; }
      grid += `M${left - 5} ${py} h${width + 5} `;
    }
    append(`
<path stroke='darkgray' stroke-width='0.5' d='\n${grid}'/>
</g>
<!-- Plot box and legend -->
<g dominant-baseline='middle' text-anchor='start'>
<path stroke='black' fill='none' d='M${left} 15 l0 555 ${width} 0 0 -555 z'/>
</g>
<!-- Datasets -->
<g fill='none' clip-path='url(#plot-area)' stroke-linejoin='round' stroke-linecap='round' stroke-width='1.5'>`);
    const colors = ["red", "green", "blue", "black", "orange", "gray", "fuchsia", "brown", "turquoise", "gold"];
    let seriesIndex = 0;
    for (const [name, points] of this.series) {
      const color = colors[seriesIndex++ % colors.length];
      append(`
<!-- ${tagLabel(name)} -->
<path stroke='${color}' d='M`);
      for (const [index, point] of points.entries()) {
        resources.admit("work", 64);
        append((index % 10 ? " " : "\n") + round(left + point.index * xScale) + " " + round(570 + min * yScale - point.value * yScale));
      }
      append("'/>");
    }
    append("\n</g></svg>\n");
    resources.admit("work", length);
    resources.admit("retained", length * 3);
    return chunks.join("");
  }
}
