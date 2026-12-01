// Gnumeric 1.12.61 plugins/excel/ms-excel-util.c font measurements.
// Copyright (C) 1999-2005 Jon K Hellan. GPL-2.0-or-later.
// Source SHA-256: 64b2c7bb115e9eda9385c29ea9ccb64d11f69413653a371f077426a483155d66.
// Portable digit-advance fallbacks at 10pt / 96 dpi.
const widths = new Map<string, number>();
for (const name of ["ar pl kaitim big5", "ar pl kaitim gb", "ar pl mingti2l big5", "ar pl sungtil gb", "albany amt", "albany", "andale sans", "arial baltic", "arial ce", "arial cyr", "arial greek", "arial tur", "arial", "baekmuk batang", "baekmuk dotum", "bell mt", "bitstream vera sans", "dejavu sans", "sans", "book antiqua", "century gothic", "east syriac adiabene", "east syriac ctesiphon", "estrangelo antioch", "estrangelo edessa", "estrangelo midyat", "estrangelo nisibin outline", "estrangelo nisibin", "estrangelo quenneshrin", "estrangelo talada", "estrangelo turabdin", "freesans", "freeserif", "gautami", "helv", "helvetica", "helvetica-light", "impact", "incised901 swc", "luxi sans", "luxi serif", "ms outlook", "ms sans serif", "microsoft sans serif", "omegaserif88591", "omegaserif88592", "omegaserif88593", "omegaserif88594", "omegaserif88595", "omegaserifviscii", "opensymbol", "palatino linotype", "palatino", "segeo", "serto batnan", "serto jerusalem outline", "serto jerusalem", "serto kharput", "serto malankara", "serto mardin", "serto urhoy", "swiss742 cn swc", "swiss742 swc", "sylfaen", "tahoma", "trebuchet ms", "tunga", "zapfhumanist dm swc"])
  widths.set(name, 7);
for (const name of ["andale mono", "baekmuk galim", "baekmuk headline", "bitstream vera sans mono", "dejavu sans mono", "bitstream vera serif", "dejavu serif", "bookman old style", "comic sans ms", "courier new", "courier", "cumberland amt", "fixedsys", "franklin gothic medium", "freemono", "lettergothic swc", "lucida console", "lucida sans unicode", "lucida sans", "luxi mono", "mangal", "suse sans mono", "suse sans", "suse serif", "shruti", "system", "terminal", "verdana"])
  widths.set(name, 8);
for (const name of ["andy mt", "arial narrow", "dutch801 swc", "garamond", "goha-tibeb zemen", "haettenschweiler", "helvetica-narrow", "ms serif", "modern", "monotype corsiva", "origgaramond swc", "roman", "small fonts", "symbol", "symbolps", "thorndale amt", "times new roman", "tms rmn", "vrinda"])
  widths.set(name, 6);
for (const name of ["arial black", "georgia", "helvetica-black", "latha", "mv boli", "raavi"])
  widths.set(name, 9);
for (const name of ["kartika", "script"])
  widths.set(name, 5);
for (const name of ["mt extra", "marlett", "monotype sorts", "webdings"])
  widths.set(name, 13);
for (const name of ["wst_czec", "wst_engl", "wst_fren", "wst_germ", "wst_ital", "wst_span", "wst_swed"])
  widths.set(name, 10);
for (const name of ["wingdings 2"])
  widths.set(name, 15);
for (const name of ["wingdings 3"])
  widths.set(name, 12);
for (const name of ["wingdings"])
  widths.set(name, 17);

// Excel's Calibri 11pt baseline is seven pixels. Arial and Times use their
// digit advance / units-per-em, before rounding at the requested point size.
widths.set("calibri", 70 / 11);
for (const name of ["arial", "arial baltic", "arial ce", "arial cyr", "arial greek", "arial tur"])
  widths.set(name, 1139 / 2048 * 10 * 96 / 72);
for (const name of ["times", "times new roman"]) widths.set(name, 0.5 * 10 * 96 / 72);

/** Points per Excel column-width character, measured in the Normal font. */
export function excelColumnWidthPoints(name = "Calibri", points = 11): number {
  // Native matching folds ASCII only, including for unknown Unicode font names.
  let key = "";
  for (const character of name) key += character >= "A" && character <= "Z" ? character.toLowerCase() : character;
  return Math.max(1, Math.round((widths.get(key) ?? 7) * points / 10)) * 72 / 96;
}

/** XLSX physical geometry uses the Normal font's digit advance in twips,
 * before the screen-pixel rounding used by BIFF/Gnumeric. */
export function xlsxColumnWidthPoints(name = "Sans", points = 10): number {
  let key = "";
  for (const character of name) key += character >= "A" && character <= "Z" ? character.toLowerCase() : character;
  // Calibri/Carlito's tabular digits have an advance of 1038 / 2048 em.
  const advance = key === "calibri" || key === "carlito" ? 1038 / 2048
    : (widths.get(key) ?? 7) * 72 / 96 / 10;
  return Math.max(1, Math.trunc(advance * points * 20)) / 20;
}
