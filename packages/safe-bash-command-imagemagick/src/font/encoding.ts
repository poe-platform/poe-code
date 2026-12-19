// FreeType encoding tags select the font's cmap, not the command's UTF-8 bytes.
const encodings: Record<string, string> = {
    adobecustom: "ADBC", adobeexpert: "ADBE", adobestandard: "ADOB",
    appleroman: "armn", big5: "big5", gb2312: "gb  ", johab: "joha",
    "latin-1": "lat1", "latin 2": "lat2", "latin-2": "lat2", none: "\0\0\0\0",
    sjiscode: "sjis", symbol: "symb", unicode: "unic", wansung: "wans"
};

export function parseFontEncoding(value: string | undefined): number {
    if (value === undefined) throw new Error("missing argument for -encoding");
    const tag = Object.hasOwn(encodings, value.toLowerCase()) ? encodings[value.toLowerCase()] : undefined;
    if (tag === undefined) throw new Error(`invalid argument for -encoding: ${value}`);
    return [...tag].reduce((code, char) => code * 256 + char.charCodeAt(0), 0);
}
