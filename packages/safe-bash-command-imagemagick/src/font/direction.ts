import createBidi, { type Bidi } from "bidi-js";

export type TextDirection = "left-to-right" | "right-to-left";
const bidi = (createBidi as unknown as () => Bidi)();

export function fontTextControl(char: string): boolean {
    const code = char.codePointAt(0)!;
    return code === 0x61c || code === 0x200e || code === 0x200f
        || code >= 0x202a && code <= 0x202e || code >= 0x2066 && code <= 0x2069;
}

// Resolve the paragraph before reordering wrapped lines: a soft break must not
// lose embeddings or the surrounding strong characters that resolve neutrals.
export function fontTextLines(text: string, direction: TextDirection = "left-to-right", lines?: string[], signal?: AbortSignal): string[] {
    if (text.length > 65536) throw new Error("font text exceeds layout limit");
    signal?.throwIfAborted();
    lines ??= text.split("\n");
    // bidi-js classifies UTF-16 units individually. Substitute equal-width BMP
    // representatives for supplementary scalars during resolution only; their
    // original glyphs and offsets are retained for rendering below.
    const supplementaryTypes: Record<string, string> = { L: "A", R: "א", AL: "ا", EN: "1", AN: "١", NSM: "\u0300", BN: "\u00ad", ON: "\ufffc" };
    let resolvedText = "";
    for (const char of text) resolvedText += char.length === 1 ? char : supplementaryTypes[bidi.getBidiCharTypeName(char)]!.repeat(2);
    const levels = bidi.getEmbeddingLevels(resolvedText, direction === "right-to-left" ? "rtl" : "ltr");
    let cursor = 0, paragraphIndex = 0;
    return lines.map(line => {
        signal?.throwIfAborted();
        const start = text.indexOf(line, cursor), end = start + line.length;
        cursor = end;
        if (text[cursor] === "\n" || text[cursor] === " " || text[cursor] === "\t") cursor++;
        while (paragraphIndex < levels.paragraphs.length && levels.paragraphs[paragraphIndex]!.end < start) paragraphIndex++;
        const paragraphs = [];
        for (let index = paragraphIndex; index < levels.paragraphs.length && levels.paragraphs[index]!.start < end; index++) {
            const paragraph = levels.paragraphs[index]!;
            paragraphs.push({ start: Math.max(0, paragraph.start - start), end: Math.min(line.length - 1, paragraph.end - start), level: paragraph.level });
        }
        // Resolve line-local trailing whitespace without rescanning other paragraphs.
        const lineLevels = { levels: levels.levels.subarray(start, end), paragraphs };
        const indices = Uint32Array.from({ length: line.length }, (_, index) => start + index);
        for (const [first, last] of bidi.getReorderSegments(resolvedText.slice(start, end), lineLevels))
            indices.subarray(first!, last! + 1).reverse();
        let visual = "";
        for (const index of indices) {
            const code = text.charCodeAt(index);
            // The resolver uses UTF-16 offsets; render supplementary glyphs once,
            // keeping surrogate pairs intact even inside a reversed run.
            if (code >= 0xdc00 && code <= 0xdfff && index > 0
                && text.charCodeAt(index - 1) >= 0xd800 && text.charCodeAt(index - 1) <= 0xdbff) continue;
            const char = String.fromCodePoint(text.codePointAt(index)!);
            if (!fontTextControl(char)) visual += levels.levels[index]! & 1 ? bidi.getMirroredCharacter(char) ?? char : char;
        }
        return visual;
    });
}
