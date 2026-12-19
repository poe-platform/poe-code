import type { RgbaImage } from "@poe-code/image-ast/portable";
import createFontRuntime from "./runtime.js";
import type { FontAnnotation } from "./annotation.js";

export function textPageLayout(input: Uint8Array, font: Uint8Array, options: Pick<FontAnnotation, "pointsize" | "density" | "fontEncoding"> & { page?: RgbaImage["virtualCanvas"]; densityGeometry?: string }, signal?: AbortSignal) {
    if (input.length > 65536) throw new Error("font text exceeds layout limit");
    if (font.length > 16 * 1024 * 1024) throw new Error("font exceeds memory limit");
    signal?.throwIfAborted();
    const page = options.page ?? { width: 612, height: 792, x: 43, y: 43 };
    const densityY = Number(options.densityGeometry?.split("x")[1]) || options.density;
    const width = Math.round((page.width || 612) * options.density / 72);
    const height = Math.round((page.height || 792) * densityY / 72);
    if (width < 1 || height < 1 || !Number.isSafeInteger(width * height) || width * height > 2 ** 20)
        throw new Error("text page exceeds pixel limit");
    const runtime = createFontRuntime({ locateFile: path => path });
    const pointer = runtime._malloc(font.length);
    if (!pointer) throw new Error("font exceeds memory limit");
    let ascent: number, lineHeight: number;
    try {
        runtime.HEAPU8.set(font, pointer);
        if (runtime._font_open(pointer, font.length, options.pointsize, options.density, options.density)) throw new Error("unable to read font");
        if (options.fontEncoding !== undefined && runtime._font_encoding(options.fontEncoding)) throw new Error("font does not support encoding");
        const metric = runtime._font_metrics() / 4;
        ascent = runtime.HEAP32[metric]! / 64;
        lineHeight = ascent - runtime.HEAP32[metric + 1]! / 64;
    } finally { runtime._font_close(); runtime._free(pointer); }
    if (!Number.isFinite(lineHeight) || lineHeight <= 0) throw new Error("invalid text line height");
    const y = Math.ceil(page.y + ascent - 0.5);
    const lines = new TextDecoder().decode(input).replaceAll("\r\n", "\n").replaceAll("\r", "\n").split("\n");
    if (lines.length > 1 && lines.at(-1) === "") lines.pop();
    const perPage = Math.max(1, Math.ceil((height - 2 * y) / lineHeight));
    const count = Math.ceil(lines.length / perPage);
    if (!Number.isSafeInteger(count) || count > 256 || width * height * count > 2 ** 20)
        throw new Error("text pages exceed pixel limit");
    const pages: string[] = [];
    for (let start = 0; start < lines.length; start += perPage) pages.push(lines.slice(start, start + perPage).join("\n") + "\n");
    return { width, height, x: page.x, y, pages };
}
