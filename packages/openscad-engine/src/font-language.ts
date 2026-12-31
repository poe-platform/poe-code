import data from "./font-language-data.json" with { type: "json" };

// Script ranges: Unicode 17 Scripts.txt and PropertyValueAliases.txt.
// Language tags: OpenType's language registry, with CLDR ISO 639 aliases.
// https://learn.microsoft.com/en-us/typography/opentype/spec/languagetags
const languages: Readonly<Record<string, number>> = data.languages;
const scripts: Readonly<Record<string, string>> = { hira: "kana", laoo: "lao ", nkoo: "nko ", vaii: "vai ", yiii: "yi  " };

export function* textLanguage(characters: readonly string[], script: string, language: string, step: () => boolean): Generator<void, [number, number]> {
  let scriptTag = 0;
  if (script) {
    const name = script.slice(0, 4).toLowerCase();
    // The public argument is an ISO 15924 script, not an OpenType table tag.
    if (name.length === 4 && [...name].every(character => character >= "a" && character <= "z")) {
      const tag = scripts[name] ?? name;
      for (let i = 0; i < 4; i++) scriptTag = scriptTag * 256 + tag.charCodeAt(i);
    }
  } else {
    let mixed = false;
    for (const character of characters) {
      const code = character.codePointAt(0)!;
      let lower = 0, upper = data.scripts.length;
      while (lower < upper) {
        if (step()) yield;
        const mid = (lower + upper) >>> 1, range = data.scripts[mid]!;
        if (code < range[0]!) upper = mid;
        else if (code > range[1]!) lower = mid + 1;
        else {
          if (scriptTag && scriptTag !== range[2]!) mixed = true;
          scriptTag = range[2]!;
          break;
        }
      }
    }
    // Native OpenSCAD leaves mixed text without a script. The ranges already
    // omit Common, Inherited and Unknown characters.
    if (mixed) scriptTag = 0;
  }
  let name = language.toLowerCase().replaceAll("_", "-");
  while (name && !languages[name]) {
    if (step()) yield;
    const separator = name.lastIndexOf("-");
    name = separator < 0 ? "" : name.slice(0, separator);
  }
  return [scriptTag, languages[name] ?? 0];
}
