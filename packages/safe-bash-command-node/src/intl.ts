/** Guest formatters retain private native references; options and results are copied across the bridge. */
export const intlSource = String.raw`
class DateTimeFormat {
  #formatter; #resolved; #format;
  constructor(locales, options = {}) {
    if (locales === null || options === null) throw new TypeError('Cannot convert null to object');
    if (typeof locales === 'string') locales = [locales];
    const copiedLocales = [];
    if (locales !== undefined) {
      const list = Object(locales), length = Math.max(0, Math.min(Math.floor(Number(list.length)) || 0, Number.MAX_SAFE_INTEGER));
      for (let i = 0; i < length; i++) if (i in list) {
        const locale = list[i];
        if (typeof locale !== 'string' && (typeof locale !== 'object' || locale === null)) throw new TypeError('Invalid locale');
        copiedLocales.push(String(locale));
      }
    }
    const copiedOptions = {};
    for (const key of ['localeMatcher', 'calendar', 'numberingSystem', 'hour12', 'hourCycle', 'timeZone', 'weekday', 'era', 'year', 'month', 'day', 'dayPeriod', 'hour', 'minute', 'second', 'fractionalSecondDigits', 'timeZoneName', 'formatMatcher', 'dateStyle', 'timeStyle']) {
      const value = options[key];
      if (value !== undefined) copiedOptions[key] = key === 'hour12' ? !!value : key === 'fractionalSecondDigits' ? +value : String(value);
    }
    this.#formatter = call('dateTimeFormatCreate', copiedLocales, copiedOptions);
    this.#resolved = call('dateTimeFormat', this.#formatter, 'resolvedOptions');
  }
  #render(method, date) {
    const time = date === undefined ? Date.now() : +date;
    if (!Number.isFinite(time) || Math.abs(time) > 8640000000000000) throw new RangeError('Invalid time value');
    return call('dateTimeFormat', this.#formatter, method, time);
  }
  get format() { return this.#format ??= date => this.#render('format', date); }
  formatToParts(date) { return this.#render('formatToParts', date); }
  resolvedOptions() { return {...this.#resolved}; }
}
globalThis.Intl = {DateTimeFormat};
`;
