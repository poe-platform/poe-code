export type HtmlLanguageChannel = "language" | "languageAsian" | "languageCs";

/** Writer keeps weak characters with the preceding script, across inline scopes. */
export function htmlLanguageChannel(character: string, previous: HtmlLanguageChannel = "language"): HtmlLanguageChannel {
  if (/[\p{Mark}\p{Separator}\p{Punctuation}\p{Symbol}]/u.test(character)) return previous;
  if (/[\p{Script_Extensions=Han}\p{Script_Extensions=Hiragana}\p{Script_Extensions=Katakana}\p{Script_Extensions=Hangul}\p{Script_Extensions=Bopomofo}\p{Script=Yi}]/u.test(character)) return "languageAsian";
  if (/[\p{Script=Arabic}\p{Script=Hebrew}\p{Script=Syriac}\p{Script=Thaana}\p{Script=Devanagari}\p{Script=Bengali}\p{Script=Gurmukhi}\p{Script=Gujarati}\p{Script=Oriya}\p{Script=Tamil}\p{Script=Telugu}\p{Script=Kannada}\p{Script=Malayalam}\p{Script=Sinhala}\p{Script=Thai}\p{Script=Lao}\p{Script=Tibetan}\p{Script=Myanmar}\p{Script=Khmer}]/u.test(character)) return "languageCs";
  return "language";
}

export function htmlLocale(value: string): string | undefined {
  try {return value ? new Intl.Locale(value).toString() : undefined;} catch {return undefined;}
}
