// Emscripten's default helpers use host-local Date methods and ignore ENV.TZ.
// Keep the zone and its formatter inside this disposable command's module.
addToLibrary({
  $jqZone__deps: ['$ENV'],
  $jqZone: {
    formatter: null,
    offset: (time) => {
      const zone = ENV.TZ;
      if (zone === undefined) return -new Date(time * 1000).getTimezoneOffset() * 60;
      if (!zone || zone === 'UTC' || zone === 'GMT') return 0;
      const fixed = /^(?:[A-Za-z]{3,}|<[^>]+>)([+-]?)(\d{1,2})(?::(\d{2}))?(?::(\d{2}))?$/.exec(zone);
      if (fixed) return (fixed[1] === '-' ? 1 : -1) *
        (+fixed[2] * 3600 + +(fixed[3] || 0) * 60 + +(fixed[4] || 0));
      if (!jqZone.formatter) {
        try {
          jqZone.formatter = new Intl.DateTimeFormat('en-US', { timeZone: zone.replace(/^:/, ''), timeZoneName: 'longOffset' });
        } catch {
          // Like libc without a matching zoneinfo file, unknown zones use UTC.
          return 0;
        }
      }
      const name = jqZone.formatter.formatToParts(new Date(time * 1000)).find(part => part.type === 'timeZoneName').value;
      const offset = /^GMT([+-])(\d{2}):(\d{2})(?::(\d{2}))?$/.exec(name);
      return offset ? (offset[1] === '+' ? 1 : -1) *
        (+offset[2] * 3600 + +offset[3] * 60 + +(offset[4] || 0)) : 0;
    },
    year: null,
    standard: 0,
    summer: 0,
    season: (year) => {
      if (jqZone.year === year) return;
      jqZone.year = year;
      const january = jqZone.offset(Date.UTC(year, 0, 1) / 1000);
      const july = jqZone.offset(Date.UTC(year, 6, 1) / 1000);
      jqZone.standard = Math.min(january, july);
      jqZone.summer = Math.max(january, july);
    },
  },
  _localtime_js__i53abi: true,
  _localtime_js__deps: ['_gmtime_js', '$jqZone'],
  _localtime_js: (time, tmPtr) => {
    const offset = jqZone.offset(time);
    __gmtime_js(time + offset, tmPtr);
    jqZone.season(new Date((time + offset) * 1000).getUTCFullYear());
    const dst = Number(jqZone.standard !== jqZone.summer && offset === jqZone.summer);
    {{{ makeSetValue('tmPtr', C_STRUCTS.tm.tm_gmtoff, 'offset', LONG_TYPE) }}};
    {{{ makeSetValue('tmPtr', C_STRUCTS.tm.tm_isdst, 'dst', 'i32') }}};
  },
  _mktime_js__i53abi: true,
  _mktime_js__deps: ['_timegm_js', '_localtime_js', '$jqZone'],
  _mktime_js: (tmPtr) => {
    // Emscripten wraps this i64-returning import in the BigInt Wasm ABI.
    const wall = Number(__timegm_js(tmPtr));
    if (!Number.isFinite(wall)) return -1;
    // Check both sides of a possible clock change. Prefer the earlier instant
    // in a repeated hour, and normalize a skipped hour forward, as Date does.
    const before = wall - jqZone.offset(wall - 86400);
    const after = wall - jqZone.offset(wall + 86400);
    const matches = [before, after].filter(time => time + jqZone.offset(time) === wall);
    const time = matches.length ? Math.min(...matches) : Math.max(before, after);
    __localtime_js(time, tmPtr);
    return time;
  },
  _tzset_js__deps: ['$jqZone', '$stringToUTF8'],
  _tzset_js: (timezone, daylight, stdName, dstName) => {
    jqZone.season(new Date().getUTCFullYear());
    {{{ makeSetValue('timezone', '0', '-jqZone.standard', '*') }}};
    {{{ makeSetValue('daylight', '0', 'Number(jqZone.standard !== jqZone.summer)', 'i32') }}};
    const name = (offset) => 'UTC' + (offset < 0 ? '-' : '+') +
      String(Math.floor(Math.abs(offset) / 3600)).padStart(2, '0') +
      String(Math.floor(Math.abs(offset) / 60) % 60).padStart(2, '0');
    stringToUTF8(name(jqZone.standard), stdName, {{{ cDefs.TZNAME_MAX + 1 }}});
    stringToUTF8(name(jqZone.summer), dstName, {{{ cDefs.TZNAME_MAX + 1 }}});
  },
});
