export function normalizeMagickKeyword(value: string): string {
    // ImageMagick ignores separators after the first character of an option name.
    return (value.slice(0, 1) + value.slice(1).replaceAll("-", "").replaceAll("_", "")).toLowerCase();
}
