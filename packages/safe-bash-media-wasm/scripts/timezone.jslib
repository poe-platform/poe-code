// Emscripten's default helpers use host-local Date methods and ignore ENV.TZ.
// Keep the zone and its formatter inside this disposable command's module.
addToLibrary({
  $mediaZone__deps: ['$ENV'],
  $mediaZone: {
    formatter: null,
    rules: undefined,
    seconds: (value) => {
      const parts = value.replace(/^[+-]/, '').split(':');
      return (value[0] === '-' ? -1 : 1) * (+parts[0] * 3600 + +(parts[1] || 0) * 60 + +(parts[2] || 0));
    },
    parseRule: (value) => {
      const rule = /^(?:M(\d{1,2})\.([1-5])\.([0-6])|(J?)(\d{1,3}))(?:\/([+-]?\d{1,3}(?::[0-5]\d){0,2}))?$/.exec(value);
      if (!rule || (rule[1] ? +rule[1] < 1 || +rule[1] > 12
        : +rule[5] < (rule[4] ? 1 : 0) || +rule[5] > 365)) return null;
      if (rule[6] && Math.abs(+rule[6].split(':')[0]) > 167) return null;
      return rule;
    },
    parseRules: (zone) => {
      const match = /^(?:[A-Za-z]{3,}|<[A-Za-z0-9+-]{3,}>)([+-]?\d{1,2}(?::[0-5]\d){0,2})(?:[A-Za-z]{3,}|<[A-Za-z0-9+-]{3,}>)([+-]?\d{1,2}(?::[0-5]\d){0,2})?,([^,]+),([^,]+)$/.exec(zone);
      if (!match) return null;
      const standard = -mediaZone.seconds(match[1]);
      const summer = match[2] ? -mediaZone.seconds(match[2]) : standard + 3600;
      if (Math.abs(+match[1].split(':')[0]) > 24 || (match[2] && Math.abs(+match[2].split(':')[0]) > 24)) return null;
      const start = mediaZone.parseRule(match[3]), end = mediaZone.parseRule(match[4]);
      return start && end ? { standard, summer, start, end } : null;
    },
    transition: (rule, year, offset) => {
      // setUTCFullYear also handles years 0..99 without Date.UTC's 1900 bias.
      const date = new Date(0);
      if (rule[1]) {
        date.setUTCFullYear(year, +rule[1] - 1, 1);
        let day = 1 + (+rule[3] - date.getUTCDay() + 7) % 7 + (+rule[2] - 1) * 7;
        date.setUTCMonth(+rule[1], 0);
        if (day > date.getUTCDate()) day -= 7; // Week 5 means the last occurrence.
        date.setUTCDate(day);
      } else {
        let day = +rule[5];
        if (rule[4]) {
          // J1..J365 omit February 29; day 0..365 includes it.
          day--;
          if (+rule[5] >= 60 && year % 4 === 0 && (year % 100 !== 0 || year % 400 === 0)) day++;
        }
        date.setUTCFullYear(year, 0, day + 1);
      }
      return date.getTime() / 1000 + (rule[6] === undefined ? 7200 : mediaZone.seconds(rule[6])) - offset;
    },
    offset: (time) => {
      const zone = ENV.TZ;
      if (zone === undefined) return -new Date(time * 1000).getTimezoneOffset() * 60;
      if (!zone || zone === 'UTC' || zone === 'GMT') return 0;
      const fixed = /^(?:[A-Za-z]{3,}|<[^>]+>)([+-]?)(\d{1,2})(?::(\d{2}))?(?::(\d{2}))?$/.exec(zone);
      if (fixed) return (fixed[1] === '-' ? 1 : -1) *
        (+fixed[2] * 3600 + +(fixed[3] || 0) * 60 + +(fixed[4] || 0));
      if (mediaZone.rules === undefined) mediaZone.rules = mediaZone.parseRules(zone);
      const rules = mediaZone.rules;
      if (rules) {
        const year = new Date(time * 1000).getUTCFullYear();
        if (rules.year !== year) {
          rules.year = year;
          rules.transitions = [];
          // Signed transition times and UTC offsets can cross a year boundary.
          // The latest transition handles either hemisphere and negative DST.
          for (let y = year - 1; y <= year + 1; y++) {
            rules.transitions.push([mediaZone.transition(rules.start, y, rules.standard), rules.summer],
              [mediaZone.transition(rules.end, y, rules.summer), rules.standard]);
          }
          rules.transitions.sort((a, b) => b[0] - a[0]);
        }
        return rules.transitions.find(transition => transition[0] <= time)?.[1] ?? rules.standard;
      }
      if (!mediaZone.formatter) {
        try {
          mediaZone.formatter = new Intl.DateTimeFormat('en-US', { timeZone: zone.replace(/^:/, ''), timeZoneName: 'longOffset' });
        } catch {
          // Like libc without a matching zoneinfo file, unknown zones use UTC.
          return 0;
        }
      }
      const name = mediaZone.formatter.formatToParts(new Date(time * 1000)).find(part => part.type === 'timeZoneName').value;
      const offset = /^GMT([+-])(\d{2}):(\d{2})(?::(\d{2}))?$/.exec(name);
      return offset ? (offset[1] === '+' ? 1 : -1) *
        (+offset[2] * 3600 + +offset[3] * 60 + +(offset[4] || 0)) : 0;
    },
    year: null,
    standard: 0,
    summer: 0,
    season: (year) => {
      if (mediaZone.year === year) return;
      mediaZone.year = year;
      const date = new Date(0);
      date.setUTCFullYear(year, 0, 1);
      mediaZone.standard = mediaZone.summer = mediaZone.offset(date.getTime() / 1000);
      if (mediaZone.rules) {
        mediaZone.standard = mediaZone.rules.standard;
        mediaZone.summer = mediaZone.rules.summer;
        return;
      }
      // Intl supplies offsets, not DST flags. Retain the positive-DST profile
      // (minimum = standard, maximum = daylight), including Casablanca's spring
      // suspension. Sample each UTC day so equal January/July offsets, or a
      // season between month starts, do not hide the change. This is an annual
      // offset heuristic, not a reconstruction of historical tzdata DST flags.
      for (date.setUTCDate(2); date.getUTCFullYear() === year; date.setUTCDate(date.getUTCDate() + 1)) {
        const offset = mediaZone.offset(date.getTime() / 1000);
        mediaZone.standard = Math.min(mediaZone.standard, offset);
        mediaZone.summer = Math.max(mediaZone.summer, offset);
      }
    },
  },
  _localtime_js__i53abi: true,
  _localtime_js__deps: ['_gmtime_js', '$mediaZone'],
  _localtime_js: (time, tmPtr) => {
    const offset = mediaZone.offset(time);
    __gmtime_js(time + offset, tmPtr);
    mediaZone.season(new Date((time + offset) * 1000).getUTCFullYear());
    const dst = Number(mediaZone.standard !== mediaZone.summer && offset === mediaZone.summer);
    {{{ makeSetValue('tmPtr', C_STRUCTS.tm.tm_gmtoff, 'offset', LONG_TYPE) }}};
    {{{ makeSetValue('tmPtr', C_STRUCTS.tm.tm_isdst, 'dst', 'i32') }}};
  },
  _mktime_js__i53abi: true,
  _mktime_js__deps: ['_timegm_js', '_localtime_js', '$mediaZone'],
  _mktime_js: (tmPtr) => {
    const dst = {{{ makeGetValue('tmPtr', C_STRUCTS.tm.tm_isdst, 'i32') }}};
    // Emscripten wraps this i64-returning import in the BigInt Wasm ABI.
    const wall = Number(__timegm_js(tmPtr));
    if (!Number.isFinite(wall)) return -1;
    // Check both sides of a possible clock change. Without a known DST flag,
    // prefer the earlier repeated instant; normalize skipped hours forward.
    const before = wall - mediaZone.offset(wall - 86400);
    const after = wall - mediaZone.offset(wall + 86400);
    const matches = [before, after].filter(time => time + mediaZone.offset(time) === wall);
    let time = matches.length ? Math.min(...matches) : Math.max(before, after);
    if (dst >= 0 && before !== after && matches.length > 1) {
      mediaZone.season(new Date(wall * 1000).getUTCFullYear());
      time = matches.find(candidate =>
        (mediaZone.standard !== mediaZone.summer && mediaZone.offset(candidate) === mediaZone.summer) === (dst > 0)) ?? time;
    }
    __localtime_js(time, tmPtr);
    return time;
  },
  _tzset_js__deps: ['$mediaZone', '$stringToUTF8'],
  _tzset_js: (timezone, daylight, stdName, dstName) => {
    mediaZone.season(new Date().getUTCFullYear());
    {{{ makeSetValue('timezone', '0', '-mediaZone.standard', '*') }}};
    {{{ makeSetValue('daylight', '0', 'Number(mediaZone.standard !== mediaZone.summer)', 'i32') }}};
    const name = (offset) => 'UTC' + (offset < 0 ? '-' : '+') +
      String(Math.floor(Math.abs(offset) / 3600)).padStart(2, '0') +
      String(Math.floor(Math.abs(offset) / 60) % 60).padStart(2, '0');
    stringToUTF8(name(mediaZone.standard), stdName, {{{ cDefs.TZNAME_MAX + 1 }}});
    stringToUTF8(name(mediaZone.summer), dstName, {{{ cDefs.TZNAME_MAX + 1 }}});
  },
});
