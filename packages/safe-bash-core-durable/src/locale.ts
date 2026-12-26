import { indexValue, joinValues, valueBytes, valueFromBytes, type Value } from './value.js';

export interface TranslationLocale {
  locale: string;
  language: string;
  domain: Value;
  directory: Value;
  cwd: string;
}

/** GNU gettext's language, territory, codeset and modifier fallback order. */
export function cataloguePaths(settings: TranslationLocale, work: (amount: number) => void): Value[] {
  const { locale, language, domain, directory, cwd } = settings;
  work(locale.length + language.length + domain.length + directory.length + cwd.length + 1);
  if (!domain.length || !locale || locale === 'POSIX' || locale === 'C' || locale.startsWith('C.')) return [];
  const paths = new Map<string, Value>();
  for (const selected of (language || locale).split(':')) {
    if (!selected) continue;
    if (selected === 'C' || selected === 'POSIX') break;
    const modifierStart = selected.indexOf('@');
    const base = modifierStart < 0 ? selected : selected.slice(0, modifierStart);
    const modifier = modifierStart < 0 ? '' : selected.slice(modifierStart);
    const codesetStart = base.indexOf('.');
    const stem = codesetStart < 0 ? base : base.slice(0, codesetStart);
    const codeset = codesetStart < 0 ? '' : base.slice(codesetStart + 1);
    const territoryStart = stem.indexOf('_');
    const name = territoryStart < 0 ? stem : stem.slice(0, territoryStart);
    const territory = territoryStart < 0 ? '' : stem.slice(territoryStart);
    let normalized = '';
    for (const character of codeset) if (character >= 'A' && character <= 'Z' || character >= 'a' && character <= 'z' || character >= '0' && character <= '9') normalized += character.toLowerCase();
    if (normalized && [...normalized].every(character => character >= '0' && character <= '9')) normalized = 'iso' + normalized;
    for (const suffix of modifier ? [modifier, ''] : ['']) for (const region of territory ? [territory, ''] : ['']) {
      for (const encoding of codeset ? [codeset, ...(normalized && normalized !== codeset ? [normalized] : []), ''] : ['']) {
        const base = directory.length ? directory : '/usr/share/locale';
        const path = joinValues([indexValue(base, '/') === 0 ? '' : cwd === '/' ? '/' : cwd + '/', base,
          `/${name}${region}${encoding ? '.' + encoding : ''}${suffix}/LC_MESSAGES/`, domain, '.mo']);
        work(path.length + 1); paths.set(JSON.stringify(path), path);
      }
    }
  }
  return [...paths.values()];
}

/** A malformed catalogue is an untranslated lookup, as with GNU gettext. */
export function catalogueTranslation(bytes: Uint8Array, message: Value, work: (amount: number) => void): Value | null {
  work(bytes.length + message.length + 1);
  if (!message.length || bytes.length < 28) return null;
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const magic = view.getUint32(0, true), little = magic === 0x950412de;
  if (!little && magic !== 0xde120495) return null;
  const read = (offset: number): number => view.getUint32(offset, little);
  if (read(4) >>> 16 > 1) return null;
  const count = read(8), originals = read(12), translations = read(16);
  if (originals > bytes.length || translations > bytes.length || count > (bytes.length - originals) / 8 || count > (bytes.length - translations) / 8) return null;
  const wanted = valueBytes(message);
  let selected: Uint8Array | null = null, header: Uint8Array | undefined;
  for (let index = 0; index < count; index++) {
    work(1);
    const length = read(originals + index * 8), offset = read(originals + index * 8 + 4);
    const translatedLength = read(translations + index * 8), translatedOffset = read(translations + index * 8 + 4);
    if (offset >= bytes.length || length >= bytes.length - offset || bytes[offset + length] !== 0 ||
      translatedOffset >= bytes.length || translatedLength >= bytes.length - translatedOffset || bytes[translatedOffset + translatedLength] !== 0) return null;
    const translated = bytes.subarray(translatedOffset, translatedOffset + translatedLength);
    if (length === 0) header = translated;
    work(Math.min(length, wanted.length) + 1);
    if (length >= wanted.length && bytes[offset + wanted.length] === 0 && wanted.every((byte, index) => bytes[offset + index] === byte)) {
      const end = translated.indexOf(0);
      selected = end < 0 ? translated : translated.subarray(0, end);
    }
  }
  if (selected === null) return null;
  let charset = '';
  if (header) {
    const text = new TextDecoder('utf-8', { fatal: false }).decode(header);
    for (const line of text.split('\n')) if (line.toLowerCase().startsWith('content-type:')) {
      for (const parameter of line.split(';').slice(1)) {
        const equals = parameter.indexOf('=');
        if (equals >= 0 && parameter.slice(0, equals).trim().toLowerCase() === 'charset') charset = parameter.slice(equals + 1).trim();
      }
    }
  }
  if (!charset) return valueFromBytes(selected);
  if (['iso-8859-1', 'iso8859-1', 'latin1'].includes(charset.toLowerCase())) {
    let value = ''; for (const byte of selected) value += String.fromCharCode(byte); return value;
  }
  try { return new TextDecoder(charset, { fatal: true, ignoreBOM: true }).decode(selected); }
  catch { return null; }
}
