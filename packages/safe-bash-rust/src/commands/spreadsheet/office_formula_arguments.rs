use std::borrow::Cow;

// Historical and current Excel expressions for the three Sheets regex calls.
// Word/digit/space shorthands first expand outside brackets, then inside brackets.
// A class containing \W becomes a union (or a word intersection if negated).
// Removing its \W atoms with \P{Any} keeps empty classes valid and captures stable.
// ASCII word ranges retain RE2 case folding without depending on Excel UCP mode.
// Digit/space complements have no case-folding pairs across the set boundary.
// Explicit ranges keep the resulting patterns valid in standard Excel PCRE2.
// Boundary helpers use ASCII word characters even inside an ignore-case group.
// The scanner skips character classes and quotes without changing captures.
// Validate authored RE2 operators before translation adds PCRE-only groups.
// Quotes and bracket literals bypass operator checks; Excel calls stay unchanged.
// Gate the scanner pattern (not its call): array IF may evaluate both branches.
// Octals become explicit PCRE2 escapes, independent of the capture count.
// A bounded REDUCE tracks repetition weights, atoms and scoped flags.
// Repetitions across flags/empty quotes wrap the preceding atom for PCRE2.
// Resolve ungreedy operators explicitly before moving flags past repetitions.
// Malformed repetition braces stay literal; legal counts share RE2's 1000 limit.
// MAP checks patterns independently; TYPE/INDEX preserves scalar results.
// Current helper locals are compact to stay within Excel's formula length limit.
// Keep saved Sheets semantics when the Excel matcher gains PCRE2 features.
// The emitted pattern scan consumes escaped backslashes and quoted regions
// from \G, then \K replaces only a real \v. It rejects the unsupported \V.
// Ordinary patterns bypass shorthand translation scans through FIND checks.
const SHEETS_REGEX: [[&str; 10]; 3] = [
    [
        "_xlfn.LAMBDA(_xlpm._regex_text,_xlpm._regex_pattern,_xlfn.REGEXTEST(IF(ISNUMBER(_xlpm._regex_text)+ISLOGICAL(_xlpm._regex_text),#VALUE!,_xlpm._regex_text),_xlpm._regex_pattern))",
        "_xlfn.LAMBDA(_xlpm._regex_text,_xlpm._regex_pattern,_xlfn.LET(_xlpm._regex_pattern,IF(ISERROR(FIND(\"\\v\",_xlpm._regex_pattern))+ISERROR(FIND(\"\\V\",_xlpm._regex_pattern))=2,_xlpm._regex_pattern,IF(_xlfn.REGEXTEST(_xlpm._regex_pattern,\"\\G(?:[^\\\\]|\\\\Q(?s:.*?)(?:\\\\E|$)|\\\\[^VQ])*\\K\\\\V\"),#VALUE!,_xlfn.REGEXREPLACE(_xlpm._regex_pattern,\"\\G(?:[^\\\\]|\\\\Q(?s:.*?)(?:\\\\E|$)|\\\\[^vQ])*\\K\\\\v\",\"\\x{B}\"))),_xlfn.REGEXTEST(IF(ISNUMBER(_xlpm._regex_text)+ISLOGICAL(_xlpm._regex_text),#VALUE!,_xlpm._regex_text),_xlpm._regex_pattern)))",
        "_xlfn.LAMBDA(_xlpm._regex_text,_xlpm._regex_pattern,_xlfn.LET(_xlpm._regex_pattern,IF(ISERROR(FIND(\"\\b\",_xlpm._regex_pattern))+ISERROR(FIND(\"\\B\",_xlpm._regex_pattern))=2,_xlpm._regex_pattern,_xlfn.REGEXREPLACE(_xlfn.REGEXREPLACE(_xlpm._regex_pattern,\"\\G(?:[^\\\\\\[]|\\\\Q(?s:.*?)(?:\\\\E|$)|\\\\[^bQ]|(?>\\[(?:\\^?\\])?(?:\\\\.|\\[:[a-z]+:\\]|[^\\]\\\\])*\\]))*\\K\\\\b\",\"(?-i:(?<![A-Za-z0-9_])(?=[A-Za-z0-9_])|(?<=[A-Za-z0-9_])(?![A-Za-z0-9_]))\"),\"\\G(?:[^\\\\\\[]|\\\\Q(?s:.*?)(?:\\\\E|$)|\\\\[^BQ]|(?>\\[(?:\\^?\\])?(?:\\\\.|\\[:[a-z]+:\\]|[^\\]\\\\])*\\]))*\\K\\\\B\",\"(?-i:(?<=[A-Za-z0-9_])(?=[A-Za-z0-9_])|(?<![A-Za-z0-9_])(?![A-Za-z0-9_]))\")),_xlfn.LET(_xlpm._regex_pattern,IF(ISERROR(FIND(\"\\v\",_xlpm._regex_pattern))+ISERROR(FIND(\"\\V\",_xlpm._regex_pattern))=2,_xlpm._regex_pattern,IF(_xlfn.REGEXTEST(_xlpm._regex_pattern,\"\\G(?:[^\\\\]|\\\\Q(?s:.*?)(?:\\\\E|$)|\\\\[^VQ])*\\K\\\\V\"),#VALUE!,_xlfn.REGEXREPLACE(_xlpm._regex_pattern,\"\\G(?:[^\\\\]|\\\\Q(?s:.*?)(?:\\\\E|$)|\\\\[^vQ])*\\K\\\\v\",\"\\x{B}\"))),_xlfn.REGEXTEST(IF(ISNUMBER(_xlpm._regex_text)+ISLOGICAL(_xlpm._regex_text),#VALUE!,_xlpm._regex_text),_xlpm._regex_pattern))))",
        "_xlfn.LAMBDA(_xlpm._regex_text,_xlpm._regex_pattern,_xlfn.LET(_xlpm._regex_pattern,IF(ISERROR(FIND(\"\\d\",_xlpm._regex_pattern)),_xlpm._regex_pattern,_xlfn.REGEXREPLACE(_xlfn.REGEXREPLACE(_xlpm._regex_pattern,\"\\G(?:[^\\\\\\[]|\\\\Q(?s:.*?)(?:\\\\E|$)|\\\\[^dQ]|(?>\\[(?:\\^?\\])?(?:\\\\.|\\[:[a-z]+:\\]|[^\\]\\\\])*\\]))*\\K\\\\d\",\"[0-9]\"),\"\\G(?:[^\\\\]|\\\\Q(?s:.*?)(?:\\\\E|$)|\\\\[^dQ])*\\K\\\\d\",\"0-9\")),_xlfn.LET(_xlpm._regex_pattern,IF(ISERROR(FIND(\"\\D\",_xlpm._regex_pattern)),_xlpm._regex_pattern,_xlfn.REGEXREPLACE(_xlfn.REGEXREPLACE(_xlpm._regex_pattern,\"\\G(?:[^\\\\\\[]|\\\\Q(?s:.*?)(?:\\\\E|$)|\\\\[^DQ]|(?>\\[(?:\\^?\\])?(?:\\\\.|\\[:[a-z]+:\\]|[^\\]\\\\])*\\]))*\\K\\\\D\",\"[\\x{0}-\\x{2f}\\x{3a}-\\x{10ffff}]\"),\"\\G(?:[^\\\\]|\\\\Q(?s:.*?)(?:\\\\E|$)|\\\\[^DQ])*\\K\\\\D\",\"\\x{0}-\\x{2f}\\x{3a}-\\x{10ffff}\")),_xlfn.LET(_xlpm._regex_pattern,IF(ISERROR(FIND(\"\\s\",_xlpm._regex_pattern)),_xlpm._regex_pattern,_xlfn.REGEXREPLACE(_xlfn.REGEXREPLACE(_xlpm._regex_pattern,\"\\G(?:[^\\\\\\[]|\\\\Q(?s:.*?)(?:\\\\E|$)|\\\\[^sQ]|(?>\\[(?:\\^?\\])?(?:\\\\.|\\[:[a-z]+:\\]|[^\\]\\\\])*\\]))*\\K\\\\s\",\"[\\x{9}-\\x{a}\\x{c}-\\x{d}\\x{20}]\"),\"\\G(?:[^\\\\]|\\\\Q(?s:.*?)(?:\\\\E|$)|\\\\[^sQ])*\\K\\\\s\",\"\\x{9}-\\x{a}\\x{c}-\\x{d}\\x{20}\")),_xlfn.LET(_xlpm._regex_pattern,IF(ISERROR(FIND(\"\\S\",_xlpm._regex_pattern)),_xlpm._regex_pattern,_xlfn.REGEXREPLACE(_xlfn.REGEXREPLACE(_xlpm._regex_pattern,\"\\G(?:[^\\\\\\[]|\\\\Q(?s:.*?)(?:\\\\E|$)|\\\\[^SQ]|(?>\\[(?:\\^?\\])?(?:\\\\.|\\[:[a-z]+:\\]|[^\\]\\\\])*\\]))*\\K\\\\S\",\"[\\x{0}-\\x{8}\\x{b}\\x{e}-\\x{1f}\\x{21}-\\x{10ffff}]\"),\"\\G(?:[^\\\\]|\\\\Q(?s:.*?)(?:\\\\E|$)|\\\\[^SQ])*\\K\\\\S\",\"\\x{0}-\\x{8}\\x{b}\\x{e}-\\x{1f}\\x{21}-\\x{10ffff}\")),_xlfn.LET(_xlpm._regex_pattern,IF(ISERROR(FIND(\"\\b\",_xlpm._regex_pattern))+ISERROR(FIND(\"\\B\",_xlpm._regex_pattern))=2,_xlpm._regex_pattern,_xlfn.REGEXREPLACE(_xlfn.REGEXREPLACE(_xlpm._regex_pattern,\"\\G(?:[^\\\\\\[]|\\\\Q(?s:.*?)(?:\\\\E|$)|\\\\[^bQ]|(?>\\[(?:\\^?\\])?(?:\\\\.|\\[:[a-z]+:\\]|[^\\]\\\\])*\\]))*\\K\\\\b\",\"(?-i:(?<![A-Za-z0-9_])(?=[A-Za-z0-9_])|(?<=[A-Za-z0-9_])(?![A-Za-z0-9_]))\"),\"\\G(?:[^\\\\\\[]|\\\\Q(?s:.*?)(?:\\\\E|$)|\\\\[^BQ]|(?>\\[(?:\\^?\\])?(?:\\\\.|\\[:[a-z]+:\\]|[^\\]\\\\])*\\]))*\\K\\\\B\",\"(?-i:(?<=[A-Za-z0-9_])(?=[A-Za-z0-9_])|(?<![A-Za-z0-9_])(?![A-Za-z0-9_]))\")),_xlfn.LET(_xlpm._regex_pattern,IF(ISERROR(FIND(\"\\v\",_xlpm._regex_pattern))+ISERROR(FIND(\"\\V\",_xlpm._regex_pattern))=2,_xlpm._regex_pattern,IF(_xlfn.REGEXTEST(_xlpm._regex_pattern,\"\\G(?:[^\\\\]|\\\\Q(?s:.*?)(?:\\\\E|$)|\\\\[^VQ])*\\K\\\\V\"),#VALUE!,_xlfn.REGEXREPLACE(_xlpm._regex_pattern,\"\\G(?:[^\\\\]|\\\\Q(?s:.*?)(?:\\\\E|$)|\\\\[^vQ])*\\K\\\\v\",\"\\x{B}\"))),_xlfn.REGEXTEST(IF(ISNUMBER(_xlpm._regex_text)+ISLOGICAL(_xlpm._regex_text),#VALUE!,_xlpm._regex_text),_xlpm._regex_pattern))))))))",
        "_xlfn.LAMBDA(_xlpm._regex_text,_xlpm._regex_pattern,_xlfn.LET(_xlpm._regex_pattern,IF(ISERROR(FIND(\"\\d\",_xlpm._regex_pattern)),_xlpm._regex_pattern,_xlfn.REGEXREPLACE(_xlfn.REGEXREPLACE(_xlpm._regex_pattern,\"\\G(?:[^\\\\\\[]|\\\\Q(?s:.*?)(?:\\\\E|$)|\\\\[^dQ]|(?>\\[(?:\\^?\\])?(?:\\\\.|\\[:\\^?[a-z]+:\\]|[^\\]\\\\])*\\]))*\\K\\\\d\",\"[0-9]\"),\"\\G(?:[^\\\\]|\\\\Q(?s:.*?)(?:\\\\E|$)|\\\\[^dQ])*\\K\\\\d\",\"0-9\")),_xlfn.LET(_xlpm._regex_pattern,IF(ISERROR(FIND(\"\\D\",_xlpm._regex_pattern)),_xlpm._regex_pattern,_xlfn.REGEXREPLACE(_xlfn.REGEXREPLACE(_xlpm._regex_pattern,\"\\G(?:[^\\\\\\[]|\\\\Q(?s:.*?)(?:\\\\E|$)|\\\\[^DQ]|(?>\\[(?:\\^?\\])?(?:\\\\.|\\[:\\^?[a-z]+:\\]|[^\\]\\\\])*\\]))*\\K\\\\D\",\"[\\x{0}-\\x{2f}\\x{3a}-\\x{10ffff}]\"),\"\\G(?:[^\\\\]|\\\\Q(?s:.*?)(?:\\\\E|$)|\\\\[^DQ])*\\K\\\\D\",\"\\x{0}-\\x{2f}\\x{3a}-\\x{10ffff}\")),_xlfn.LET(_xlpm._regex_pattern,IF(ISERROR(FIND(\"\\s\",_xlpm._regex_pattern)),_xlpm._regex_pattern,_xlfn.REGEXREPLACE(_xlfn.REGEXREPLACE(_xlpm._regex_pattern,\"\\G(?:[^\\\\\\[]|\\\\Q(?s:.*?)(?:\\\\E|$)|\\\\[^sQ]|(?>\\[(?:\\^?\\])?(?:\\\\.|\\[:\\^?[a-z]+:\\]|[^\\]\\\\])*\\]))*\\K\\\\s\",\"[\\x{9}-\\x{a}\\x{c}-\\x{d}\\x{20}]\"),\"\\G(?:[^\\\\]|\\\\Q(?s:.*?)(?:\\\\E|$)|\\\\[^sQ])*\\K\\\\s\",\"\\x{9}-\\x{a}\\x{c}-\\x{d}\\x{20}\")),_xlfn.LET(_xlpm._regex_pattern,IF(ISERROR(FIND(\"\\S\",_xlpm._regex_pattern)),_xlpm._regex_pattern,_xlfn.REGEXREPLACE(_xlfn.REGEXREPLACE(_xlpm._regex_pattern,\"\\G(?:[^\\\\\\[]|\\\\Q(?s:.*?)(?:\\\\E|$)|\\\\[^SQ]|(?>\\[(?:\\^?\\])?(?:\\\\.|\\[:\\^?[a-z]+:\\]|[^\\]\\\\])*\\]))*\\K\\\\S\",\"[\\x{0}-\\x{8}\\x{b}\\x{e}-\\x{1f}\\x{21}-\\x{10ffff}]\"),\"\\G(?:[^\\\\]|\\\\Q(?s:.*?)(?:\\\\E|$)|\\\\[^SQ])*\\K\\\\S\",\"\\x{0}-\\x{8}\\x{b}\\x{e}-\\x{1f}\\x{21}-\\x{10ffff}\")),_xlfn.LET(_xlpm._regex_pattern,IF(ISERROR(FIND(\"\\b\",_xlpm._regex_pattern))+ISERROR(FIND(\"\\B\",_xlpm._regex_pattern))=2,_xlpm._regex_pattern,_xlfn.REGEXREPLACE(_xlfn.REGEXREPLACE(_xlpm._regex_pattern,\"\\G(?:[^\\\\\\[]|\\\\Q(?s:.*?)(?:\\\\E|$)|\\\\[^bQ]|(?>\\[(?:\\^?\\])?(?:\\\\.|\\[:\\^?[a-z]+:\\]|[^\\]\\\\])*\\]))*\\K\\\\b\",\"(?-i:(?<![A-Za-z0-9_])(?=[A-Za-z0-9_])|(?<=[A-Za-z0-9_])(?![A-Za-z0-9_]))\"),\"\\G(?:[^\\\\\\[]|\\\\Q(?s:.*?)(?:\\\\E|$)|\\\\[^BQ]|(?>\\[(?:\\^?\\])?(?:\\\\.|\\[:\\^?[a-z]+:\\]|[^\\]\\\\])*\\]))*\\K\\\\B\",\"(?-i:(?<=[A-Za-z0-9_])(?=[A-Za-z0-9_])|(?<![A-Za-z0-9_])(?![A-Za-z0-9_]))\")),_xlfn.LET(_xlpm._regex_pattern,IF(ISERROR(FIND(\"\\v\",_xlpm._regex_pattern))+ISERROR(FIND(\"\\V\",_xlpm._regex_pattern))=2,_xlpm._regex_pattern,IF(_xlfn.REGEXTEST(_xlpm._regex_pattern,\"\\G(?:[^\\\\]|\\\\Q(?s:.*?)(?:\\\\E|$)|\\\\[^VQ])*\\K\\\\V\"),#VALUE!,_xlfn.REGEXREPLACE(_xlpm._regex_pattern,\"\\G(?:[^\\\\]|\\\\Q(?s:.*?)(?:\\\\E|$)|\\\\[^vQ])*\\K\\\\v\",\"\\x{B}\"))),_xlfn.REGEXTEST(IF(ISNUMBER(_xlpm._regex_text)+ISLOGICAL(_xlpm._regex_text),#VALUE!,_xlpm._regex_text),_xlpm._regex_pattern))))))))",
        "_xlfn.LAMBDA(_xlpm._regex_text,_xlpm._regex_pattern,_xlfn.LET(_xlpm._regex_pattern,IF(ISERROR(FIND(\"\\w\",_xlpm._regex_pattern)),_xlpm._regex_pattern,_xlfn.REGEXREPLACE(_xlfn.REGEXREPLACE(_xlpm._regex_pattern,\"\\G(?:[^\\\\\\[]|(?>\\\\Q(?s:.*?)(?:\\\\E|$))|\\\\[^wQ]|(?>\\[\\^?\\]?(?:(?>\\\\Q(?s:.*?)(?:\\\\E|$))|\\\\[^Q]|\\[:\\^?[a-z]+:\\]|(?!\\[:)[^\\]\\\\])*\\]))*\\K\\\\w\",\"[0-9A-Za-z_]\"),\"\\G(?:[^\\\\]|(?>\\\\Q(?s:.*?)(?:\\\\E|$))|\\\\[^wQ])*\\K\\\\w\",\"0-9A-Za-z_\")),_xlfn.LET(_xlpm._regex_pattern,IF(ISERROR(FIND(\"\\W\",_xlpm._regex_pattern)),_xlpm._regex_pattern,_xlfn.REGEXREPLACE(_xlfn.REGEXREPLACE(_xlfn.REGEXREPLACE(_xlfn.REGEXREPLACE(_xlpm._regex_pattern,\"\\G(?:[^\\\\\\[]|(?>\\\\Q(?s:.*?)(?:\\\\E|$))|\\\\[^WQ]|(?>\\[\\^?\\]?(?:(?>\\\\Q(?s:.*?)(?:\\\\E|$))|\\\\[^Q]|\\[:\\^?[a-z]+:\\]|(?!\\[:)[^\\]\\\\])*\\]))*\\K\\\\W\",\"[^0-9A-Za-z_]\"),\"\\G(?:[^\\\\\\[]|(?>\\\\Q(?s:.*?)(?:\\\\E|$))|\\\\[^Q]|(?>\\[\\^?\\]?(?:(?>\\\\Q(?s:.*?)(?:\\\\E|$))|\\\\[^Q]|\\[:\\^?[a-z]+:\\]|(?!\\[:)[^\\]\\\\])*\\]))*?\\K(\\[(?!\\^)\\]?(?:(?>\\\\Q(?s:.*?)(?:\\\\E|$))|\\\\[^WQ]|\\[:\\^?[a-z]+:\\]|(?!\\[:)[^\\]\\\\])*\\\\W(?:(?>\\\\Q(?s:.*?)(?:\\\\E|$))|\\\\[^Q]|\\[:\\^?[a-z]+:\\]|(?!\\[:)[^\\]\\\\])*\\])\",\"(?:[^0-9A-Za-z_]|$1)\"),\"\\G(?:[^\\\\\\[]|(?>\\\\Q(?s:.*?)(?:\\\\E|$))|\\\\[^Q]|(?>\\[\\^?\\]?(?:(?>\\\\Q(?s:.*?)(?:\\\\E|$))|\\\\[^Q]|\\[:\\^?[a-z]+:\\]|(?!\\[:)[^\\]\\\\])*\\]))*?\\K(\\[\\^\\]?(?:(?>\\\\Q(?s:.*?)(?:\\\\E|$))|\\\\[^WQ]|\\[:\\^?[a-z]+:\\]|(?!\\[:)[^\\]\\\\])*\\\\W(?:(?>\\\\Q(?s:.*?)(?:\\\\E|$))|\\\\[^Q]|\\[:\\^?[a-z]+:\\]|(?!\\[:)[^\\]\\\\])*\\])\",\"(?:(?=[0-9A-Za-z_])$1)\"),\"\\G(?:[^\\\\]|(?>\\\\Q(?s:.*?)(?:\\\\E|$))|\\\\[^WQ])*\\K\\\\W\",\"\\P{Any}\")),_xlfn.LET(_xlpm._regex_pattern,IF(ISERROR(FIND(\"\\d\",_xlpm._regex_pattern)),_xlpm._regex_pattern,_xlfn.REGEXREPLACE(_xlfn.REGEXREPLACE(_xlpm._regex_pattern,\"\\G(?:[^\\\\\\[]|\\\\Q(?s:.*?)(?:\\\\E|$)|\\\\[^dQ]|(?>\\[(?:\\^?\\])?(?:\\\\.|\\[:\\^?[a-z]+:\\]|[^\\]\\\\])*\\]))*\\K\\\\d\",\"[0-9]\"),\"\\G(?:[^\\\\]|\\\\Q(?s:.*?)(?:\\\\E|$)|\\\\[^dQ])*\\K\\\\d\",\"0-9\")),_xlfn.LET(_xlpm._regex_pattern,IF(ISERROR(FIND(\"\\D\",_xlpm._regex_pattern)),_xlpm._regex_pattern,_xlfn.REGEXREPLACE(_xlfn.REGEXREPLACE(_xlpm._regex_pattern,\"\\G(?:[^\\\\\\[]|\\\\Q(?s:.*?)(?:\\\\E|$)|\\\\[^DQ]|(?>\\[(?:\\^?\\])?(?:\\\\.|\\[:\\^?[a-z]+:\\]|[^\\]\\\\])*\\]))*\\K\\\\D\",\"[\\x{0}-\\x{2f}\\x{3a}-\\x{10ffff}]\"),\"\\G(?:[^\\\\]|\\\\Q(?s:.*?)(?:\\\\E|$)|\\\\[^DQ])*\\K\\\\D\",\"\\x{0}-\\x{2f}\\x{3a}-\\x{10ffff}\")),_xlfn.LET(_xlpm._regex_pattern,IF(ISERROR(FIND(\"\\s\",_xlpm._regex_pattern)),_xlpm._regex_pattern,_xlfn.REGEXREPLACE(_xlfn.REGEXREPLACE(_xlpm._regex_pattern,\"\\G(?:[^\\\\\\[]|\\\\Q(?s:.*?)(?:\\\\E|$)|\\\\[^sQ]|(?>\\[(?:\\^?\\])?(?:\\\\.|\\[:\\^?[a-z]+:\\]|[^\\]\\\\])*\\]))*\\K\\\\s\",\"[\\x{9}-\\x{a}\\x{c}-\\x{d}\\x{20}]\"),\"\\G(?:[^\\\\]|\\\\Q(?s:.*?)(?:\\\\E|$)|\\\\[^sQ])*\\K\\\\s\",\"\\x{9}-\\x{a}\\x{c}-\\x{d}\\x{20}\")),_xlfn.LET(_xlpm._regex_pattern,IF(ISERROR(FIND(\"\\S\",_xlpm._regex_pattern)),_xlpm._regex_pattern,_xlfn.REGEXREPLACE(_xlfn.REGEXREPLACE(_xlpm._regex_pattern,\"\\G(?:[^\\\\\\[]|\\\\Q(?s:.*?)(?:\\\\E|$)|\\\\[^SQ]|(?>\\[(?:\\^?\\])?(?:\\\\.|\\[:\\^?[a-z]+:\\]|[^\\]\\\\])*\\]))*\\K\\\\S\",\"[\\x{0}-\\x{8}\\x{b}\\x{e}-\\x{1f}\\x{21}-\\x{10ffff}]\"),\"\\G(?:[^\\\\]|\\\\Q(?s:.*?)(?:\\\\E|$)|\\\\[^SQ])*\\K\\\\S\",\"\\x{0}-\\x{8}\\x{b}\\x{e}-\\x{1f}\\x{21}-\\x{10ffff}\")),_xlfn.LET(_xlpm._regex_pattern,IF(ISERROR(FIND(\"\\b\",_xlpm._regex_pattern))+ISERROR(FIND(\"\\B\",_xlpm._regex_pattern))=2,_xlpm._regex_pattern,_xlfn.REGEXREPLACE(_xlfn.REGEXREPLACE(_xlpm._regex_pattern,\"\\G(?:[^\\\\\\[]|\\\\Q(?s:.*?)(?:\\\\E|$)|\\\\[^bQ]|(?>\\[(?:\\^?\\])?(?:\\\\.|\\[:\\^?[a-z]+:\\]|[^\\]\\\\])*\\]))*\\K\\\\b\",\"(?-i:(?<![A-Za-z0-9_])(?=[A-Za-z0-9_])|(?<=[A-Za-z0-9_])(?![A-Za-z0-9_]))\"),\"\\G(?:[^\\\\\\[]|\\\\Q(?s:.*?)(?:\\\\E|$)|\\\\[^BQ]|(?>\\[(?:\\^?\\])?(?:\\\\.|\\[:\\^?[a-z]+:\\]|[^\\]\\\\])*\\]))*\\K\\\\B\",\"(?-i:(?<=[A-Za-z0-9_])(?=[A-Za-z0-9_])|(?<![A-Za-z0-9_])(?![A-Za-z0-9_]))\")),_xlfn.LET(_xlpm._regex_pattern,IF(ISERROR(FIND(\"\\v\",_xlpm._regex_pattern))+ISERROR(FIND(\"\\V\",_xlpm._regex_pattern))=2,_xlpm._regex_pattern,IF(_xlfn.REGEXTEST(_xlpm._regex_pattern,\"\\G(?:[^\\\\]|\\\\Q(?s:.*?)(?:\\\\E|$)|\\\\[^VQ])*\\K\\\\V\"),#VALUE!,_xlfn.REGEXREPLACE(_xlpm._regex_pattern,\"\\G(?:[^\\\\]|\\\\Q(?s:.*?)(?:\\\\E|$)|\\\\[^vQ])*\\K\\\\v\",\"\\x{B}\"))),_xlfn.REGEXTEST(IF(ISNUMBER(_xlpm._regex_text)+ISLOGICAL(_xlpm._regex_text),#VALUE!,_xlpm._regex_text),_xlpm._regex_pattern))))))))))",
        "_xlfn.LAMBDA(_xlpm._regex_text,_xlpm._regex_pattern,_xlfn.LET(_xlpm._regex_pattern,IF(_xlfn.REGEXTEST(_xlpm._regex_pattern,IF(_xlfn.REGEXTEST(_xlpm._regex_pattern,\"\\\\(?:[ceghijklmoquyEFGHIJKLMNORTUVXYZ1-9]|[^\\x00-\\x7F])\"),\"\\G(?:(?>\\\\Q(?s:.*?)(?:\\\\E|$))|\\\\[^Q]|[^\\\\])*?\\K\\\\(?:[A-Za-z](?<![aAfntvrbBdDsSwWCpPQxz])|[1-7](?![0-7])|[89]|[^\\x00-\\x7F])\",\"(?!)\"))+_xlfn.REGEXTEST(_xlpm._regex_pattern,IF(_xlfn.REGEXTEST(_xlpm._regex_pattern,\"\\(\\?(?!:|P<|<(?![=!])|[imsU]+(?:-[imsU]+)?[):]|-[imsU]+[):])|\\(\\*\")+_xlfn.REGEXTEST(_xlpm._regex_pattern,\"[*+?}][*+?]\")+_xlfn.REGEXTEST(_xlpm._regex_pattern,\"\\[(?s:.*)\\\\[bB]\"),\"\\G(?:(?>\\\\Q(?s:.*?)(?:\\\\E|$))|\\\\[^Q]|(?>\\[\\^?\\]?(?:(?>\\\\Q(?s:.*?)(?:\\\\E|$))|\\\\[^Q]|\\[:\\^?[a-z]+:\\]|(?!\\[:)[^\\]\\\\])*\\])|[^\\[\\\\])*?\\K(?:(?:\\(\\?(?!:|P<|<(?![=!])|[imsU]+(?:-[imsU]+)?[):]|-[imsU]+[):])|\\(\\*)|(?:[*+?]|\\{(?:0|[1-9][0-9]*)(?:,(?:0|[1-9][0-9]*)?)?\\})(?:[*+]|\\?[?*+])|\\[\\^?\\]?(?:(?>\\\\Q(?s:.*?)(?:\\\\E|$))|\\\\[^Q]|\\[:\\^?[a-z]+:\\]|(?!\\[:)[^\\]\\\\])*?\\\\[bB])\",\"(?!)\")),#VALUE!,IF(ISERROR(FIND(\"\\w\",_xlpm._regex_pattern)),_xlpm._regex_pattern,_xlfn.REGEXREPLACE(_xlfn.REGEXREPLACE(_xlpm._regex_pattern,\"\\G(?:[^\\\\\\[]|(?>\\\\Q(?s:.*?)(?:\\\\E|$))|\\\\[^wQ]|(?>\\[\\^?\\]?(?:(?>\\\\Q(?s:.*?)(?:\\\\E|$))|\\\\[^Q]|\\[:\\^?[a-z]+:\\]|(?!\\[:)[^\\]\\\\])*\\]))*\\K\\\\w\",\"[0-9A-Za-z_]\"),\"\\G(?:[^\\\\]|(?>\\\\Q(?s:.*?)(?:\\\\E|$))|\\\\[^wQ])*\\K\\\\w\",\"0-9A-Za-z_\"))),_xlfn.LET(_xlpm._regex_pattern,IF(ISERROR(FIND(\"\\W\",_xlpm._regex_pattern)),_xlpm._regex_pattern,_xlfn.REGEXREPLACE(_xlfn.REGEXREPLACE(_xlfn.REGEXREPLACE(_xlfn.REGEXREPLACE(_xlpm._regex_pattern,\"\\G(?:[^\\\\\\[]|(?>\\\\Q(?s:.*?)(?:\\\\E|$))|\\\\[^WQ]|(?>\\[\\^?\\]?(?:(?>\\\\Q(?s:.*?)(?:\\\\E|$))|\\\\[^Q]|\\[:\\^?[a-z]+:\\]|(?!\\[:)[^\\]\\\\])*\\]))*\\K\\\\W\",\"[^0-9A-Za-z_]\"),\"\\G(?:[^\\\\\\[]|(?>\\\\Q(?s:.*?)(?:\\\\E|$))|\\\\[^Q]|(?>\\[\\^?\\]?(?:(?>\\\\Q(?s:.*?)(?:\\\\E|$))|\\\\[^Q]|\\[:\\^?[a-z]+:\\]|(?!\\[:)[^\\]\\\\])*\\]))*?\\K(\\[(?!\\^)\\]?(?:(?>\\\\Q(?s:.*?)(?:\\\\E|$))|\\\\[^WQ]|\\[:\\^?[a-z]+:\\]|(?!\\[:)[^\\]\\\\])*\\\\W(?:(?>\\\\Q(?s:.*?)(?:\\\\E|$))|\\\\[^Q]|\\[:\\^?[a-z]+:\\]|(?!\\[:)[^\\]\\\\])*\\])\",\"(?:[^0-9A-Za-z_]|$1)\"),\"\\G(?:[^\\\\\\[]|(?>\\\\Q(?s:.*?)(?:\\\\E|$))|\\\\[^Q]|(?>\\[\\^?\\]?(?:(?>\\\\Q(?s:.*?)(?:\\\\E|$))|\\\\[^Q]|\\[:\\^?[a-z]+:\\]|(?!\\[:)[^\\]\\\\])*\\]))*?\\K(\\[\\^\\]?(?:(?>\\\\Q(?s:.*?)(?:\\\\E|$))|\\\\[^WQ]|\\[:\\^?[a-z]+:\\]|(?!\\[:)[^\\]\\\\])*\\\\W(?:(?>\\\\Q(?s:.*?)(?:\\\\E|$))|\\\\[^Q]|\\[:\\^?[a-z]+:\\]|(?!\\[:)[^\\]\\\\])*\\])\",\"(?:(?=[0-9A-Za-z_])$1)\"),\"\\G(?:[^\\\\]|(?>\\\\Q(?s:.*?)(?:\\\\E|$))|\\\\[^WQ])*\\K\\\\W\",\"\\P{Any}\")),_xlfn.LET(_xlpm._regex_pattern,IF(ISERROR(FIND(\"\\d\",_xlpm._regex_pattern)),_xlpm._regex_pattern,_xlfn.REGEXREPLACE(_xlfn.REGEXREPLACE(_xlpm._regex_pattern,\"\\G(?:[^\\\\\\[]|\\\\Q(?s:.*?)(?:\\\\E|$)|\\\\[^dQ]|(?>\\[(?:\\^?\\])?(?:\\\\.|\\[:\\^?[a-z]+:\\]|[^\\]\\\\])*\\]))*\\K\\\\d\",\"[0-9]\"),\"\\G(?:[^\\\\]|\\\\Q(?s:.*?)(?:\\\\E|$)|\\\\[^dQ])*\\K\\\\d\",\"0-9\")),_xlfn.LET(_xlpm._regex_pattern,IF(ISERROR(FIND(\"\\D\",_xlpm._regex_pattern)),_xlpm._regex_pattern,_xlfn.REGEXREPLACE(_xlfn.REGEXREPLACE(_xlpm._regex_pattern,\"\\G(?:[^\\\\\\[]|\\\\Q(?s:.*?)(?:\\\\E|$)|\\\\[^DQ]|(?>\\[(?:\\^?\\])?(?:\\\\.|\\[:\\^?[a-z]+:\\]|[^\\]\\\\])*\\]))*\\K\\\\D\",\"[\\x{0}-\\x{2f}\\x{3a}-\\x{10ffff}]\"),\"\\G(?:[^\\\\]|\\\\Q(?s:.*?)(?:\\\\E|$)|\\\\[^DQ])*\\K\\\\D\",\"\\x{0}-\\x{2f}\\x{3a}-\\x{10ffff}\")),_xlfn.LET(_xlpm._regex_pattern,IF(ISERROR(FIND(\"\\s\",_xlpm._regex_pattern)),_xlpm._regex_pattern,_xlfn.REGEXREPLACE(_xlfn.REGEXREPLACE(_xlpm._regex_pattern,\"\\G(?:[^\\\\\\[]|\\\\Q(?s:.*?)(?:\\\\E|$)|\\\\[^sQ]|(?>\\[(?:\\^?\\])?(?:\\\\.|\\[:\\^?[a-z]+:\\]|[^\\]\\\\])*\\]))*\\K\\\\s\",\"[\\x{9}-\\x{a}\\x{c}-\\x{d}\\x{20}]\"),\"\\G(?:[^\\\\]|\\\\Q(?s:.*?)(?:\\\\E|$)|\\\\[^sQ])*\\K\\\\s\",\"\\x{9}-\\x{a}\\x{c}-\\x{d}\\x{20}\")),_xlfn.LET(_xlpm._regex_pattern,IF(ISERROR(FIND(\"\\S\",_xlpm._regex_pattern)),_xlpm._regex_pattern,_xlfn.REGEXREPLACE(_xlfn.REGEXREPLACE(_xlpm._regex_pattern,\"\\G(?:[^\\\\\\[]|\\\\Q(?s:.*?)(?:\\\\E|$)|\\\\[^SQ]|(?>\\[(?:\\^?\\])?(?:\\\\.|\\[:\\^?[a-z]+:\\]|[^\\]\\\\])*\\]))*\\K\\\\S\",\"[\\x{0}-\\x{8}\\x{b}\\x{e}-\\x{1f}\\x{21}-\\x{10ffff}]\"),\"\\G(?:[^\\\\]|\\\\Q(?s:.*?)(?:\\\\E|$)|\\\\[^SQ])*\\K\\\\S\",\"\\x{0}-\\x{8}\\x{b}\\x{e}-\\x{1f}\\x{21}-\\x{10ffff}\")),_xlfn.LET(_xlpm._regex_pattern,IF(ISERROR(FIND(\"\\b\",_xlpm._regex_pattern))+ISERROR(FIND(\"\\B\",_xlpm._regex_pattern))=2,_xlpm._regex_pattern,_xlfn.REGEXREPLACE(_xlfn.REGEXREPLACE(_xlpm._regex_pattern,\"\\G(?:[^\\\\\\[]|\\\\Q(?s:.*?)(?:\\\\E|$)|\\\\[^bQ]|(?>\\[(?:\\^?\\])?(?:\\\\.|\\[:\\^?[a-z]+:\\]|[^\\]\\\\])*\\]))*\\K\\\\b\",\"(?-i:(?<![A-Za-z0-9_])(?=[A-Za-z0-9_])|(?<=[A-Za-z0-9_])(?![A-Za-z0-9_]))\"),\"\\G(?:[^\\\\\\[]|\\\\Q(?s:.*?)(?:\\\\E|$)|\\\\[^BQ]|(?>\\[(?:\\^?\\])?(?:\\\\.|\\[:\\^?[a-z]+:\\]|[^\\]\\\\])*\\]))*\\K\\\\B\",\"(?-i:(?<=[A-Za-z0-9_])(?=[A-Za-z0-9_])|(?<![A-Za-z0-9_])(?![A-Za-z0-9_]))\")),_xlfn.LET(_xlpm._regex_pattern,IF(ISERROR(FIND(\"\\v\",_xlpm._regex_pattern))+ISERROR(FIND(\"\\V\",_xlpm._regex_pattern))=2,_xlpm._regex_pattern,IF(_xlfn.REGEXTEST(_xlpm._regex_pattern,\"\\G(?:[^\\\\]|\\\\Q(?s:.*?)(?:\\\\E|$)|\\\\[^VQ])*\\K\\\\V\"),#VALUE!,_xlfn.REGEXREPLACE(_xlpm._regex_pattern,\"\\G(?:[^\\\\]|\\\\Q(?s:.*?)(?:\\\\E|$)|\\\\[^vQ])*\\K\\\\v\",\"\\x{B}\"))),_xlfn.REGEXTEST(IF(ISNUMBER(_xlpm._regex_text)+ISLOGICAL(_xlpm._regex_text),#VALUE!,_xlpm._regex_text),_xlpm._regex_pattern))))))))))",
        "_xlfn.LAMBDA(_xlpm._regex_text,_xlpm._regex_pattern,_xlfn.LET(_xlpm._regex_pattern,_xlfn.REGEXREPLACE(IF(_xlfn.REGEXTEST(_xlpm._regex_pattern,IF(_xlfn.REGEXTEST(_xlpm._regex_pattern,\"\\\\(?:[ceghijklmoquyEFGHIJKLMNORTUVXYZ1-9]|[^\\x00-\\x7F])\"),\"\\G(?:(?>\\\\Q(?s:.*?)(?:\\\\E|$))|\\\\[^Q]|[^\\\\])*?\\K\\\\(?:[A-Za-z](?<![aAfntvrbBdDsSwWCpPQxz])|[1-7](?![0-7])|[89]|[^\\x00-\\x7F])\",\"(?!)\"))+_xlfn.REGEXTEST(_xlpm._regex_pattern,IF(_xlfn.REGEXTEST(_xlpm._regex_pattern,\"\\(\\?(?!:|P<|<(?![=!])|[imsU]+(?:-[imsU]+)?[):]|-[imsU]+[):])|\\(\\*\")+_xlfn.REGEXTEST(_xlpm._regex_pattern,\"[*+?}][*+?]\")+_xlfn.REGEXTEST(_xlpm._regex_pattern,\"\\[(?s:.*)\\\\[AbBCQz]\"),\"\\G(?:(?>\\\\Q(?s:.*?)(?:\\\\E|$))|\\\\[^Q]|(?>\\[\\^?\\]?(?:(?>\\\\Q(?s:.*?)(?:\\\\E|$))|\\\\[^Q]|\\[:\\^?[a-z]+:\\]|(?!\\[:)[^\\]\\\\])*\\])|[^\\[\\\\])*?\\K(?:(?:\\(\\?(?!:|P<|<(?![=!])|[imsU]+(?:-[imsU]+)?[):]|-[imsU]+[):])|\\(\\*)|(?:[*+?]|\\{(?:0|[1-9][0-9]*)(?:,(?:0|[1-9][0-9]*)?)?\\})(?:[*+]|\\?[?*+])|\\[\\^?\\]?(?:(?>\\\\Q(?s:.*?)(?:\\\\E|$))|\\\\[^Q]|\\[:\\^?[a-z]+:\\]|(?!\\[:)[^\\]\\\\])*?\\\\[AbBCQz])\",\"(?!)\")),#VALUE!,IF(ISERROR(FIND(\"\\w\",_xlpm._regex_pattern)),_xlpm._regex_pattern,_xlfn.REGEXREPLACE(_xlfn.REGEXREPLACE(_xlpm._regex_pattern,\"\\G(?:[^\\\\\\[]|(?>\\\\Q(?s:.*?)(?:\\\\E|$))|\\\\[^wQ]|(?>\\[\\^?\\]?(?:(?>\\\\Q(?s:.*?)(?:\\\\E|$))|\\\\[^Q]|\\[:\\^?[a-z]+:\\]|(?!\\[:)[^\\]\\\\])*\\]))*\\K\\\\w\",\"[0-9A-Za-z_]\"),\"\\G(?:[^\\\\]|(?>\\\\Q(?s:.*?)(?:\\\\E|$))|\\\\[^wQ])*\\K\\\\w\",\"0-9A-Za-z_\"))),IF(_xlfn.REGEXTEST(_xlpm._regex_pattern,\"\\\\[0-7]\"),\"\\G(?:[^\\\\]|(?>\\\\Q(?s:.*?)(?:\\\\E|$))|\\\\[^Q])*?\\K\\\\([0-7]{2,3}|0)\",\"(?!)\"),\"\\o{$1}\"),_xlfn.LET(_xlpm._regex_pattern,IF(ISERROR(FIND(\"\\W\",_xlpm._regex_pattern)),_xlpm._regex_pattern,_xlfn.REGEXREPLACE(_xlfn.REGEXREPLACE(_xlfn.REGEXREPLACE(_xlfn.REGEXREPLACE(_xlpm._regex_pattern,\"\\G(?:[^\\\\\\[]|(?>\\\\Q(?s:.*?)(?:\\\\E|$))|\\\\[^WQ]|(?>\\[\\^?\\]?(?:(?>\\\\Q(?s:.*?)(?:\\\\E|$))|\\\\[^Q]|\\[:\\^?[a-z]+:\\]|(?!\\[:)[^\\]\\\\])*\\]))*\\K\\\\W\",\"[^0-9A-Za-z_]\"),\"\\G(?:[^\\\\\\[]|(?>\\\\Q(?s:.*?)(?:\\\\E|$))|\\\\[^Q]|(?>\\[\\^?\\]?(?:(?>\\\\Q(?s:.*?)(?:\\\\E|$))|\\\\[^Q]|\\[:\\^?[a-z]+:\\]|(?!\\[:)[^\\]\\\\])*\\]))*?\\K(\\[(?!\\^)\\]?(?:(?>\\\\Q(?s:.*?)(?:\\\\E|$))|\\\\[^WQ]|\\[:\\^?[a-z]+:\\]|(?!\\[:)[^\\]\\\\])*\\\\W(?:(?>\\\\Q(?s:.*?)(?:\\\\E|$))|\\\\[^Q]|\\[:\\^?[a-z]+:\\]|(?!\\[:)[^\\]\\\\])*\\])\",\"(?:[^0-9A-Za-z_]|$1)\"),\"\\G(?:[^\\\\\\[]|(?>\\\\Q(?s:.*?)(?:\\\\E|$))|\\\\[^Q]|(?>\\[\\^?\\]?(?:(?>\\\\Q(?s:.*?)(?:\\\\E|$))|\\\\[^Q]|\\[:\\^?[a-z]+:\\]|(?!\\[:)[^\\]\\\\])*\\]))*?\\K(\\[\\^\\]?(?:(?>\\\\Q(?s:.*?)(?:\\\\E|$))|\\\\[^WQ]|\\[:\\^?[a-z]+:\\]|(?!\\[:)[^\\]\\\\])*\\\\W(?:(?>\\\\Q(?s:.*?)(?:\\\\E|$))|\\\\[^Q]|\\[:\\^?[a-z]+:\\]|(?!\\[:)[^\\]\\\\])*\\])\",\"(?:(?=[0-9A-Za-z_])$1)\"),\"\\G(?:[^\\\\]|(?>\\\\Q(?s:.*?)(?:\\\\E|$))|\\\\[^WQ])*\\K\\\\W\",\"\\P{Any}\")),_xlfn.LET(_xlpm._regex_pattern,IF(ISERROR(FIND(\"\\d\",_xlpm._regex_pattern)),_xlpm._regex_pattern,_xlfn.REGEXREPLACE(_xlfn.REGEXREPLACE(_xlpm._regex_pattern,\"\\G(?:[^\\\\\\[]|\\\\Q(?s:.*?)(?:\\\\E|$)|\\\\[^dQ]|(?>\\[(?:\\^?\\])?(?:\\\\.|\\[:\\^?[a-z]+:\\]|[^\\]\\\\])*\\]))*\\K\\\\d\",\"[0-9]\"),\"\\G(?:[^\\\\]|\\\\Q(?s:.*?)(?:\\\\E|$)|\\\\[^dQ])*\\K\\\\d\",\"0-9\")),_xlfn.LET(_xlpm._regex_pattern,IF(ISERROR(FIND(\"\\D\",_xlpm._regex_pattern)),_xlpm._regex_pattern,_xlfn.REGEXREPLACE(_xlfn.REGEXREPLACE(_xlpm._regex_pattern,\"\\G(?:[^\\\\\\[]|\\\\Q(?s:.*?)(?:\\\\E|$)|\\\\[^DQ]|(?>\\[(?:\\^?\\])?(?:\\\\.|\\[:\\^?[a-z]+:\\]|[^\\]\\\\])*\\]))*\\K\\\\D\",\"[\\x{0}-\\x{2f}\\x{3a}-\\x{10ffff}]\"),\"\\G(?:[^\\\\]|\\\\Q(?s:.*?)(?:\\\\E|$)|\\\\[^DQ])*\\K\\\\D\",\"\\x{0}-\\x{2f}\\x{3a}-\\x{10ffff}\")),_xlfn.LET(_xlpm._regex_pattern,IF(ISERROR(FIND(\"\\s\",_xlpm._regex_pattern)),_xlpm._regex_pattern,_xlfn.REGEXREPLACE(_xlfn.REGEXREPLACE(_xlpm._regex_pattern,\"\\G(?:[^\\\\\\[]|\\\\Q(?s:.*?)(?:\\\\E|$)|\\\\[^sQ]|(?>\\[(?:\\^?\\])?(?:\\\\.|\\[:\\^?[a-z]+:\\]|[^\\]\\\\])*\\]))*\\K\\\\s\",\"[\\x{9}-\\x{a}\\x{c}-\\x{d}\\x{20}]\"),\"\\G(?:[^\\\\]|\\\\Q(?s:.*?)(?:\\\\E|$)|\\\\[^sQ])*\\K\\\\s\",\"\\x{9}-\\x{a}\\x{c}-\\x{d}\\x{20}\")),_xlfn.LET(_xlpm._regex_pattern,IF(ISERROR(FIND(\"\\S\",_xlpm._regex_pattern)),_xlpm._regex_pattern,_xlfn.REGEXREPLACE(_xlfn.REGEXREPLACE(_xlpm._regex_pattern,\"\\G(?:[^\\\\\\[]|\\\\Q(?s:.*?)(?:\\\\E|$)|\\\\[^SQ]|(?>\\[(?:\\^?\\])?(?:\\\\.|\\[:\\^?[a-z]+:\\]|[^\\]\\\\])*\\]))*\\K\\\\S\",\"[\\x{0}-\\x{8}\\x{b}\\x{e}-\\x{1f}\\x{21}-\\x{10ffff}]\"),\"\\G(?:[^\\\\]|\\\\Q(?s:.*?)(?:\\\\E|$)|\\\\[^SQ])*\\K\\\\S\",\"\\x{0}-\\x{8}\\x{b}\\x{e}-\\x{1f}\\x{21}-\\x{10ffff}\")),_xlfn.LET(_xlpm._regex_pattern,IF(ISERROR(FIND(\"\\b\",_xlpm._regex_pattern))+ISERROR(FIND(\"\\B\",_xlpm._regex_pattern))=2,_xlpm._regex_pattern,_xlfn.REGEXREPLACE(_xlfn.REGEXREPLACE(_xlpm._regex_pattern,\"\\G(?:[^\\\\\\[]|\\\\Q(?s:.*?)(?:\\\\E|$)|\\\\[^bQ]|(?>\\[(?:\\^?\\])?(?:\\\\.|\\[:\\^?[a-z]+:\\]|[^\\]\\\\])*\\]))*\\K\\\\b\",\"(?-i:(?<![A-Za-z0-9_])(?=[A-Za-z0-9_])|(?<=[A-Za-z0-9_])(?![A-Za-z0-9_]))\"),\"\\G(?:[^\\\\\\[]|\\\\Q(?s:.*?)(?:\\\\E|$)|\\\\[^BQ]|(?>\\[(?:\\^?\\])?(?:\\\\.|\\[:\\^?[a-z]+:\\]|[^\\]\\\\])*\\]))*\\K\\\\B\",\"(?-i:(?<=[A-Za-z0-9_])(?=[A-Za-z0-9_])|(?<![A-Za-z0-9_])(?![A-Za-z0-9_]))\")),_xlfn.LET(_xlpm._regex_pattern,IF(ISERROR(FIND(\"\\v\",_xlpm._regex_pattern))+ISERROR(FIND(\"\\V\",_xlpm._regex_pattern))=2,_xlpm._regex_pattern,IF(_xlfn.REGEXTEST(_xlpm._regex_pattern,\"\\G(?:[^\\\\]|\\\\Q(?s:.*?)(?:\\\\E|$)|\\\\[^VQ])*\\K\\\\V\"),#VALUE!,_xlfn.REGEXREPLACE(_xlpm._regex_pattern,\"\\G(?:[^\\\\]|\\\\Q(?s:.*?)(?:\\\\E|$)|\\\\[^vQ])*\\K\\\\v\",\"\\x{B}\"))),_xlfn.REGEXTEST(IF(ISNUMBER(_xlpm._regex_text)+ISLOGICAL(_xlpm._regex_text),#VALUE!,_xlpm._regex_text),_xlpm._regex_pattern))))))))))",
        "_xlfn.LAMBDA(_xlpm._regex_text,_xlpm._regex_pattern,_xlfn.LET(_xlpm._regex_pattern,_xlfn.LET(_xlpm._regex_repeat_source,_xlfn.REGEXREPLACE(IF(_xlfn.REGEXTEST(_xlpm._regex_pattern,IF(_xlfn.REGEXTEST(_xlpm._regex_pattern,\"\\\\(?:[ceghijklmoquyEFGHIJKLMNORTUVXYZ1-9]|[^\\x00-\\x7F])\"),\"\\G(?:(?>\\\\Q(?s:.*?)(?:\\\\E|$))|\\\\[^Q]|[^\\\\])*?\\K\\\\(?:[A-Za-z](?<![aAfntvrbBdDsSwWCpPQxz])|[1-7](?![0-7])|[89]|[^\\x00-\\x7F])\",\"(?!)\"))+_xlfn.REGEXTEST(_xlpm._regex_pattern,IF(_xlfn.REGEXTEST(_xlpm._regex_pattern,\"\\(\\?(?!:|P<|<(?![=!])|[imsU]+(?:-[imsU]+)?[):]|-[imsU]+[):])|\\(\\*\")+_xlfn.REGEXTEST(_xlpm._regex_pattern,\"[*+?}](?:[*+?]|\\{)\")+_xlfn.REGEXTEST(_xlpm._regex_pattern,\"\\[(?s:.*)\\\\[AbBCQz]\"),\"\\G(?:(?>\\\\Q(?s:.*?)(?:\\\\E|$))|\\\\[^Q]|(?>\\[\\^?\\]?(?:(?>\\\\Q(?s:.*?)(?:\\\\E|$))|\\\\[^Q]|\\[:\\^?[a-z]+:\\]|(?!\\[:)[^\\]\\\\])*\\])|[^\\[\\\\])*?\\K(?:(?:\\(\\?(?!:|P<|<(?![=!])|[imsU]+(?:-[imsU]+)?[):]|-[imsU]+[):])|\\(\\*)|(?:[*+?]|\\{(?:0|[1-9][0-9]{0,8})(?:,(?:0|[1-9][0-9]{0,8})?)?\\})(?>\\??)(?:[*+?]|\\{(?:0|[1-9][0-9]{0,8})(?:,(?:0|[1-9][0-9]{0,8})?)?\\})|\\[\\^?\\]?(?:(?>\\\\Q(?s:.*?)(?:\\\\E|$))|\\\\[^Q]|\\[:\\^?[a-z]+:\\]|(?!\\[:)[^\\]\\\\])*?\\\\[AbBCQz])\",\"(?!)\")),#VALUE!,IF(ISERROR(FIND(\"\\w\",_xlpm._regex_pattern)),_xlpm._regex_pattern,_xlfn.REGEXREPLACE(_xlfn.REGEXREPLACE(_xlpm._regex_pattern,\"\\G(?:[^\\\\\\[]|(?>\\\\Q(?s:.*?)(?:\\\\E|$))|\\\\[^wQ]|(?>\\[\\^?\\]?(?:(?>\\\\Q(?s:.*?)(?:\\\\E|$))|\\\\[^Q]|\\[:\\^?[a-z]+:\\]|(?!\\[:)[^\\]\\\\])*\\]))*\\K\\\\w\",\"[0-9A-Za-z_]\"),\"\\G(?:[^\\\\]|(?>\\\\Q(?s:.*?)(?:\\\\E|$))|\\\\[^wQ])*\\K\\\\w\",\"0-9A-Za-z_\"))),IF(_xlfn.REGEXTEST(_xlpm._regex_pattern,\"\\\\[0-7]\"),\"\\G(?:[^\\\\]|(?>\\\\Q(?s:.*?)(?:\\\\E|$))|\\\\[^Q])*?\\K\\\\([0-7]{2,3}|0)\",\"(?!)\"),\"\\o{$1}\"),_xlpm._regex_repeat_checked,_xlfn.MAP(_xlpm._regex_repeat_source,_xlfn.LAMBDA(_xlpm._regex_repeat_pat,_xlfn.LET(_xlpm._regex_repeat_has,NOT(ISERROR(FIND(\"{\",_xlpm._regex_repeat_pat))),IF(_xlpm._regex_repeat_has,IF(ISERROR(_xlfn.REDUCE(\"1,1|\",_xlfn.REGEXEXTRACT(\" \"&IF(_xlpm._regex_repeat_has,_xlpm._regex_repeat_pat,\"\"),IF(_xlpm._regex_repeat_has,\"(?>\\\\Q(?s:.*?)(?:\\\\E|$))|(?>\\\\(?:[xo]\\{[0-9A-Fa-f]+\\}|[pP]\\{[^}]+\\}|[^Q]))|(?>\\[\\^?\\]?(?:\\\\.|\\[:\\^?[a-z]+:\\]|(?!\\[:)[^\\]\\\\])*\\])|\\(\\?(?:P?<[^>]*>|[imsU]*(?:-[imsU]+)?[:)])|[()]|\\{(?:0|[1-9][0-9]{0,8})(?:,(?:0|[1-9][0-9]{0,8})?)?\\}|(?s:.)\",\"(?s:.)\"),1),_xlfn.LAMBDA(_xlpm._regex_repeat_st,_xlpm._regex_repeat_tk,_xlfn.LET(_xlpm._regex_repeat_hi,--_xlfn.TEXTBEFORE(_xlpm._regex_repeat_st,\",\"),_xlpm._regex_repeat_last,--_xlfn.TEXTBEFORE(_xlfn.TEXTAFTER(_xlpm._regex_repeat_st,\",\"),\"|\"),_xlpm._regex_repeat_stack,_xlfn.TEXTAFTER(_xlpm._regex_repeat_st,\"|\"),_xlpm._regex_repeat_kind,LEFT(_xlpm._regex_repeat_tk,1),IF(_xlpm._regex_repeat_kind=\"(\",IF(RIGHT(_xlpm._regex_repeat_tk,1)=\")\",_xlpm._regex_repeat_st,\"1,1|\"&_xlpm._regex_repeat_st),IF(_xlpm._regex_repeat_tk=\")\",MAX(--_xlfn.TEXTBEFORE(_xlpm._regex_repeat_stack,\",\"),_xlpm._regex_repeat_hi)&\",\"&_xlpm._regex_repeat_hi&\"|\"&_xlfn.TEXTAFTER(_xlpm._regex_repeat_stack,\"|\"),IF(AND(_xlpm._regex_repeat_kind=\"{\",LEN(_xlpm._regex_repeat_tk)>1),_xlfn.LET(_xlpm._regex_repeat_cnt,MAX(--_xlfn.REGEXEXTRACT(_xlpm._regex_repeat_tk,\"[0-9]+\",1)),_xlpm._regex_repeat_weight,_xlpm._regex_repeat_last*MAX(1,_xlpm._regex_repeat_cnt),IF(_xlpm._regex_repeat_weight>1000,#VALUE!,MAX(_xlpm._regex_repeat_hi,_xlpm._regex_repeat_weight)&\",\"&_xlpm._regex_repeat_weight&\"|\"&_xlpm._regex_repeat_stack)),IF(OR(_xlpm._regex_repeat_tk=\"*\",_xlpm._regex_repeat_tk=\"+\",_xlpm._regex_repeat_tk=\"?\",_xlpm._regex_repeat_tk=\"\\Q\\E\"),_xlpm._regex_repeat_st,_xlpm._regex_repeat_hi&\",1|\"&_xlpm._regex_repeat_stack)))))))),#VALUE!,_xlfn.REGEXREPLACE(_xlpm._regex_repeat_pat,IF(_xlpm._regex_repeat_has,\"\\G(?:[^\\\\\\[]|(?>\\\\Q(?s:.*?)(?:\\\\E|$))|(?>\\\\(?:[xo]\\{[0-9A-Fa-f]+\\}|[pP]\\{[^}]+\\}|[^Q]))|(?>\\[\\^?\\]?(?:\\\\.|\\[:\\^?[a-z]+:\\]|(?!\\[:)[^\\]\\\\])*\\]))*?\\K\\{(?!(?:0|[1-9][0-9]{0,8})(?:,(?:0|[1-9][0-9]{0,8})?)?\\})\",\"(?!)\"),\"\\{\",0)),_xlpm._regex_repeat_pat)))),IF(TYPE(_xlpm._regex_repeat_source)=64,_xlpm._regex_repeat_checked,INDEX(_xlpm._regex_repeat_checked,1,1))),_xlfn.LET(_xlpm._regex_pattern,IF(ISERROR(FIND(\"\\W\",_xlpm._regex_pattern)),_xlpm._regex_pattern,_xlfn.REGEXREPLACE(_xlfn.REGEXREPLACE(_xlfn.REGEXREPLACE(_xlfn.REGEXREPLACE(_xlpm._regex_pattern,\"\\G(?:[^\\\\\\[]|(?>\\\\Q(?s:.*?)(?:\\\\E|$))|\\\\[^WQ]|(?>\\[\\^?\\]?(?:(?>\\\\Q(?s:.*?)(?:\\\\E|$))|\\\\[^Q]|\\[:\\^?[a-z]+:\\]|(?!\\[:)[^\\]\\\\])*\\]))*\\K\\\\W\",\"[^0-9A-Za-z_]\"),\"\\G(?:[^\\\\\\[]|(?>\\\\Q(?s:.*?)(?:\\\\E|$))|\\\\[^Q]|(?>\\[\\^?\\]?(?:(?>\\\\Q(?s:.*?)(?:\\\\E|$))|\\\\[^Q]|\\[:\\^?[a-z]+:\\]|(?!\\[:)[^\\]\\\\])*\\]))*?\\K(\\[(?!\\^)\\]?(?:(?>\\\\Q(?s:.*?)(?:\\\\E|$))|\\\\[^WQ]|\\[:\\^?[a-z]+:\\]|(?!\\[:)[^\\]\\\\])*\\\\W(?:(?>\\\\Q(?s:.*?)(?:\\\\E|$))|\\\\[^Q]|\\[:\\^?[a-z]+:\\]|(?!\\[:)[^\\]\\\\])*\\])\",\"(?:[^0-9A-Za-z_]|$1)\"),\"\\G(?:[^\\\\\\[]|(?>\\\\Q(?s:.*?)(?:\\\\E|$))|\\\\[^Q]|(?>\\[\\^?\\]?(?:(?>\\\\Q(?s:.*?)(?:\\\\E|$))|\\\\[^Q]|\\[:\\^?[a-z]+:\\]|(?!\\[:)[^\\]\\\\])*\\]))*?\\K(\\[\\^\\]?(?:(?>\\\\Q(?s:.*?)(?:\\\\E|$))|\\\\[^WQ]|\\[:\\^?[a-z]+:\\]|(?!\\[:)[^\\]\\\\])*\\\\W(?:(?>\\\\Q(?s:.*?)(?:\\\\E|$))|\\\\[^Q]|\\[:\\^?[a-z]+:\\]|(?!\\[:)[^\\]\\\\])*\\])\",\"(?:(?=[0-9A-Za-z_])$1)\"),\"\\G(?:[^\\\\]|(?>\\\\Q(?s:.*?)(?:\\\\E|$))|\\\\[^WQ])*\\K\\\\W\",\"\\P{Any}\")),_xlfn.LET(_xlpm._regex_pattern,IF(ISERROR(FIND(\"\\d\",_xlpm._regex_pattern)),_xlpm._regex_pattern,_xlfn.REGEXREPLACE(_xlfn.REGEXREPLACE(_xlpm._regex_pattern,\"\\G(?:[^\\\\\\[]|\\\\Q(?s:.*?)(?:\\\\E|$)|\\\\[^dQ]|(?>\\[(?:\\^?\\])?(?:\\\\.|\\[:\\^?[a-z]+:\\]|[^\\]\\\\])*\\]))*\\K\\\\d\",\"[0-9]\"),\"\\G(?:[^\\\\]|\\\\Q(?s:.*?)(?:\\\\E|$)|\\\\[^dQ])*\\K\\\\d\",\"0-9\")),_xlfn.LET(_xlpm._regex_pattern,IF(ISERROR(FIND(\"\\D\",_xlpm._regex_pattern)),_xlpm._regex_pattern,_xlfn.REGEXREPLACE(_xlfn.REGEXREPLACE(_xlpm._regex_pattern,\"\\G(?:[^\\\\\\[]|\\\\Q(?s:.*?)(?:\\\\E|$)|\\\\[^DQ]|(?>\\[(?:\\^?\\])?(?:\\\\.|\\[:\\^?[a-z]+:\\]|[^\\]\\\\])*\\]))*\\K\\\\D\",\"[\\x{0}-\\x{2f}\\x{3a}-\\x{10ffff}]\"),\"\\G(?:[^\\\\]|\\\\Q(?s:.*?)(?:\\\\E|$)|\\\\[^DQ])*\\K\\\\D\",\"\\x{0}-\\x{2f}\\x{3a}-\\x{10ffff}\")),_xlfn.LET(_xlpm._regex_pattern,IF(ISERROR(FIND(\"\\s\",_xlpm._regex_pattern)),_xlpm._regex_pattern,_xlfn.REGEXREPLACE(_xlfn.REGEXREPLACE(_xlpm._regex_pattern,\"\\G(?:[^\\\\\\[]|\\\\Q(?s:.*?)(?:\\\\E|$)|\\\\[^sQ]|(?>\\[(?:\\^?\\])?(?:\\\\.|\\[:\\^?[a-z]+:\\]|[^\\]\\\\])*\\]))*\\K\\\\s\",\"[\\x{9}-\\x{a}\\x{c}-\\x{d}\\x{20}]\"),\"\\G(?:[^\\\\]|\\\\Q(?s:.*?)(?:\\\\E|$)|\\\\[^sQ])*\\K\\\\s\",\"\\x{9}-\\x{a}\\x{c}-\\x{d}\\x{20}\")),_xlfn.LET(_xlpm._regex_pattern,IF(ISERROR(FIND(\"\\S\",_xlpm._regex_pattern)),_xlpm._regex_pattern,_xlfn.REGEXREPLACE(_xlfn.REGEXREPLACE(_xlpm._regex_pattern,\"\\G(?:[^\\\\\\[]|\\\\Q(?s:.*?)(?:\\\\E|$)|\\\\[^SQ]|(?>\\[(?:\\^?\\])?(?:\\\\.|\\[:\\^?[a-z]+:\\]|[^\\]\\\\])*\\]))*\\K\\\\S\",\"[\\x{0}-\\x{8}\\x{b}\\x{e}-\\x{1f}\\x{21}-\\x{10ffff}]\"),\"\\G(?:[^\\\\]|\\\\Q(?s:.*?)(?:\\\\E|$)|\\\\[^SQ])*\\K\\\\S\",\"\\x{0}-\\x{8}\\x{b}\\x{e}-\\x{1f}\\x{21}-\\x{10ffff}\")),_xlfn.LET(_xlpm._regex_pattern,IF(ISERROR(FIND(\"\\b\",_xlpm._regex_pattern))+ISERROR(FIND(\"\\B\",_xlpm._regex_pattern))=2,_xlpm._regex_pattern,_xlfn.REGEXREPLACE(_xlfn.REGEXREPLACE(_xlpm._regex_pattern,\"\\G(?:[^\\\\\\[]|\\\\Q(?s:.*?)(?:\\\\E|$)|\\\\[^bQ]|(?>\\[(?:\\^?\\])?(?:\\\\.|\\[:\\^?[a-z]+:\\]|[^\\]\\\\])*\\]))*\\K\\\\b\",\"(?-i:(?<![A-Za-z0-9_])(?=[A-Za-z0-9_])|(?<=[A-Za-z0-9_])(?![A-Za-z0-9_]))\"),\"\\G(?:[^\\\\\\[]|\\\\Q(?s:.*?)(?:\\\\E|$)|\\\\[^BQ]|(?>\\[(?:\\^?\\])?(?:\\\\.|\\[:\\^?[a-z]+:\\]|[^\\]\\\\])*\\]))*\\K\\\\B\",\"(?-i:(?<=[A-Za-z0-9_])(?=[A-Za-z0-9_])|(?<![A-Za-z0-9_])(?![A-Za-z0-9_]))\")),_xlfn.LET(_xlpm._regex_pattern,IF(ISERROR(FIND(\"\\v\",_xlpm._regex_pattern))+ISERROR(FIND(\"\\V\",_xlpm._regex_pattern))=2,_xlpm._regex_pattern,IF(_xlfn.REGEXTEST(_xlpm._regex_pattern,\"\\G(?:[^\\\\]|\\\\Q(?s:.*?)(?:\\\\E|$)|\\\\[^VQ])*\\K\\\\V\"),#VALUE!,_xlfn.REGEXREPLACE(_xlpm._regex_pattern,\"\\G(?:[^\\\\]|\\\\Q(?s:.*?)(?:\\\\E|$)|\\\\[^vQ])*\\K\\\\v\",\"\\x{B}\"))),_xlfn.REGEXTEST(IF(ISNUMBER(_xlpm._regex_text)+ISLOGICAL(_xlpm._regex_text),#VALUE!,_xlpm._regex_text),_xlpm._regex_pattern))))))))))",
        "_xlfn.LAMBDA(_xlpm._a,_xlpm._b,_xlfn.LET(_xlpm._b,_xlfn.LET(_xlpm._c,_xlfn.REGEXREPLACE(IF(_xlfn.REGEXTEST(_xlpm._b,IF(_xlfn.REGEXTEST(_xlpm._b,\"\\\\(?:[ceghijklmoquyEFGHIJKLMNORTUVXYZ1-9]|[^\\x00-\\x7F])\"),\"\\G(?:(?>\\\\Q(?s:.*?)(?:\\\\E|$))|\\\\[^Q]|[^\\\\])*?\\K\\\\(?:[A-Za-z](?<![aAfntvrbBdDsSwWCpPQxz])|[1-7](?![0-7])|[89]|[^\\x00-\\x7F])\",\"(?!)\"))+_xlfn.REGEXTEST(_xlpm._b,IF(_xlfn.REGEXTEST(_xlpm._b,\"\\(\\?(?!:|P<|<(?![=!])|[imsU]+(?:-[imsU]+)?[):]|-[imsU]+[):])|\\(\\*\")+_xlfn.REGEXTEST(_xlpm._b,\"[*+?}](?:[*+?]|\\{)\")+_xlfn.REGEXTEST(_xlpm._b,\"\\[(?s:.*)\\\\[AbBCQz]\"),\"\\G(?:(?>\\\\Q(?s:.*?)(?:\\\\E|$))|\\\\[^Q]|(?>\\[\\^?\\]?(?:(?>\\\\Q(?s:.*?)(?:\\\\E|$))|\\\\[^Q]|\\[:\\^?[a-z]+:\\]|(?!\\[:)[^\\]\\\\])*\\])|[^\\[\\\\])*?\\K(?:(?:\\(\\?(?!:|P<|<(?![=!])|[imsU]+(?:-[imsU]+)?[):]|-[imsU]+[):])|\\(\\*)|(?:[*+?]|\\{(?:0|[1-9][0-9]{0,8})(?:,(?:0|[1-9][0-9]{0,8})?)?\\})(?>\\??)(?:[*+?]|\\{(?:0|[1-9][0-9]{0,8})(?:,(?:0|[1-9][0-9]{0,8})?)?\\})|\\[\\^?\\]?(?:(?>\\\\Q(?s:.*?)(?:\\\\E|$))|\\\\[^Q]|\\[:\\^?[a-z]+:\\]|(?!\\[:)[^\\]\\\\])*?\\\\[AbBCQz])\",\"(?!)\")),#VALUE!,IF(ISERROR(FIND(\"\\w\",_xlpm._b)),_xlpm._b,_xlfn.REGEXREPLACE(_xlfn.REGEXREPLACE(_xlpm._b,\"\\G(?:[^\\\\\\[]|(?>\\\\Q(?s:.*?)(?:\\\\E|$))|\\\\[^wQ]|(?>\\[\\^?\\]?(?:(?>\\\\Q(?s:.*?)(?:\\\\E|$))|\\\\[^Q]|\\[:\\^?[a-z]+:\\]|(?!\\[:)[^\\]\\\\])*\\]))*\\K\\\\w\",\"[0-9A-Za-z_]\"),\"\\G(?:[^\\\\]|(?>\\\\Q(?s:.*?)(?:\\\\E|$))|\\\\[^wQ])*\\K\\\\w\",\"0-9A-Za-z_\"))),IF(_xlfn.REGEXTEST(_xlpm._b,\"\\\\[0-7]\"),\"\\G(?:[^\\\\]|(?>\\\\Q(?s:.*?)(?:\\\\E|$))|\\\\[^Q])*?\\K\\\\([0-7]{2,3}|0)\",\"(?!)\"),\"\\o{$1}\"),_xlpm._d,_xlfn.MAP(_xlpm._c,_xlfn.LAMBDA(_xlpm._e,IF(OR(NOT(ISERROR(FIND(\"{\",_xlpm._e))),IF(ISERROR(FIND(\"(?\",_xlpm._e))+ISERROR(FIND(\"\\Q\",_xlpm._e))=2,FALSE,_xlfn.REGEXTEST(_xlpm._e,\"(?:\\(\\?[imsU-]+\\)|\\\\Q\\\\E)[*+?]\"))),IFERROR(_xlfn.LET(_xlpm._f,_xlfn.REDUCE(_xlfn.HSTACK(1,1,0,0,\"\",\"\",\"\"),_xlfn.REGEXEXTRACT(_xlpm._e,\"(?>\\\\Q(?s:.*?)(?:\\\\E|$))|(?>\\\\(?:x(?:\\{[0-9A-Fa-f]+\\}|[0-9A-Fa-f]{2})|o\\{[0-7]+\\}|[pP](?:\\{[^}]+\\}|[A-Za-z])|[^Q]))|(?>\\[\\^?\\]?(?:\\\\.|\\[:\\^?[a-z]+:\\]|(?!\\[:)[^\\]\\\\])*\\])|\\(\\?(?:P?<[^>]*>|[imsU]*(?:-[imsU]+)?[:)])|(?:[*+?]|\\{(?:0|[1-9][0-9]{0,8})(?:,(?:0|[1-9][0-9]{0,8})?)?\\})\\??|(?s:.)\",1),_xlfn.LAMBDA(_xlpm._g,_xlpm._h,_xlfn.LET(_xlpm._i,INDEX(_xlpm._g,1,1),_xlpm._j,INDEX(_xlpm._g,1,2),_xlpm._k,INDEX(_xlpm._g,1,3),_xlpm._l,INDEX(_xlpm._g,1,4),_xlpm._m,INDEX(_xlpm._g,1,5),_xlpm._n,INDEX(_xlpm._g,1,6),_xlpm._o,INDEX(_xlpm._g,1,7),_xlpm._p,LEFT(_xlpm._h,1),IF(_xlpm._p=\"(\",_xlfn.LET(_xlpm._q,_xlfn.REGEXTEST(_xlpm._h,\"^\\(\\?[imsU]*(?:-[imsU]+)?[:)]$\"),_xlpm._r,IF(_xlpm._q,SUBSTITUTE(SUBSTITUTE(SUBSTITUTE(SUBSTITUTE(_xlpm._h,\"U\",\"\"),\"-)\",\")\"),\"-:\",\":\"),\"(?)\",\"\"),_xlpm._h),_xlpm._s,IF(_xlpm._q,IF(ISNUMBER(FIND(\"U\",_xlfn.TEXTAFTER(_xlpm._h&\"-\",\"-\"))),0,IF(ISNUMBER(FIND(\"U\",_xlfn.TEXTBEFORE(_xlpm._h&\"-\",\"-\"))),1,_xlpm._l)),_xlpm._l),IF(RIGHT(_xlpm._h,1)=\")\",_xlfn.HSTACK(_xlpm._i,_xlpm._j,_xlpm._k,_xlpm._s,_xlpm._m,_xlpm._n,_xlpm._o&_xlpm._r),_xlfn.HSTACK(1,1,0,_xlpm._s,_xlpm._i&\",\"&(LEN(_xlpm._n&_xlpm._o)+1)&\",\"&_xlpm._l&\"|\"&_xlpm._m,_xlpm._n&_xlpm._o&_xlpm._r,\"\"))),IF(_xlpm._h=\")\",_xlfn.LET(_xlpm._t,_xlfn.TEXTBEFORE(_xlpm._m,\"|\"),_xlpm._u,--_xlfn.TEXTBEFORE(_xlpm._t,\",\"),_xlpm._v,--_xlfn.TEXTBEFORE(_xlfn.TEXTAFTER(_xlpm._t,\",\"),\",\"),_xlpm._w,--_xlfn.TEXTAFTER(_xlpm._t,\",\",2),_xlfn.HSTACK(MAX(_xlpm._i,_xlpm._u),_xlpm._i,_xlpm._v,_xlpm._w,_xlfn.TEXTAFTER(_xlpm._m,\"|\"),_xlpm._n&_xlpm._o&_xlpm._h,\"\")),IF(_xlfn.REGEXTEST(_xlpm._h,\"^(?:[*+?]|\\{(?:0|[1-9][0-9]{0,8})(?:,(?:0|[1-9][0-9]{0,8})?)?\\})\\??$\"),_xlfn.LET(_xlpm._x,AND(LEN(_xlpm._h)>1,RIGHT(_xlpm._h,1)=\"?\"),_xlpm._y,LEFT(_xlpm._h,LEN(_xlpm._h)-_xlpm._x),_xlpm._z,_xlpm._j*IF(_xlpm._p=\"{\",MAX(1,--_xlfn.REGEXEXTRACT(_xlpm._y,\"[0-9]+\",1)),1),IF(OR(_xlpm._k=0,_xlpm._z>1000),#VALUE!,_xlfn.HSTACK(MAX(_xlpm._i,_xlpm._z),_xlpm._z,_xlpm._k,_xlpm._l,_xlpm._m,LEFT(_xlpm._n,_xlpm._k-1)&\"(?:\"&MID(_xlpm._n,_xlpm._k,LEN(_xlpm._n))&\")\"&_xlpm._y&IF(--_xlpm._x<>_xlpm._l,\"?\",\"\"),_xlpm._o))),IF(LEFT(_xlpm._h,2)=\"\\Q\",_xlfn.LET(_xlpm._aa,MID(_xlpm._h,3,LEN(_xlpm._h)-IF(RIGHT(_xlpm._h,2)=\"\\E\",4,2)),IF(_xlpm._aa=\"\",_xlpm._g,_xlfn.LET(_xlpm._ab,_xlfn.REGEXEXTRACT(_xlpm._aa,\"(?s:.)$\",0),_xlpm._ac,_xlpm._n&_xlpm._o&\"\\Q\"&LEFT(_xlpm._aa,LEN(_xlpm._aa)-LEN(_xlpm._ab))&\"\\E\",_xlfn.HSTACK(_xlpm._i,1,LEN(_xlpm._ac)+1,_xlpm._l,_xlpm._m,_xlpm._ac&\"\\Q\"&_xlpm._ab&\"\\E\",\"\")))),_xlfn.HSTACK(_xlpm._i,1,IF(_xlpm._h=\"|\",0,LEN(_xlpm._n&_xlpm._o)+1),_xlpm._l,_xlpm._m,_xlpm._n&_xlpm._o&IF(_xlpm._h=\"{\",\"\\{\",_xlpm._h),\"\")))))))),INDEX(_xlpm._f,1,6)&INDEX(_xlpm._f,1,7)),#VALUE!),_xlpm._e))),IF(TYPE(_xlpm._c)=64,_xlpm._d,INDEX(_xlpm._d,1,1))),_xlfn.LET(_xlpm._b,IF(ISERROR(FIND(\"\\W\",_xlpm._b)),_xlpm._b,_xlfn.REGEXREPLACE(_xlfn.REGEXREPLACE(_xlfn.REGEXREPLACE(_xlfn.REGEXREPLACE(_xlpm._b,\"\\G(?:[^\\\\\\[]|(?>\\\\Q(?s:.*?)(?:\\\\E|$))|\\\\[^WQ]|(?>\\[\\^?\\]?(?:(?>\\\\Q(?s:.*?)(?:\\\\E|$))|\\\\[^Q]|\\[:\\^?[a-z]+:\\]|(?!\\[:)[^\\]\\\\])*\\]))*\\K\\\\W\",\"[^0-9A-Za-z_]\"),\"\\G(?:[^\\\\\\[]|(?>\\\\Q(?s:.*?)(?:\\\\E|$))|\\\\[^Q]|(?>\\[\\^?\\]?(?:(?>\\\\Q(?s:.*?)(?:\\\\E|$))|\\\\[^Q]|\\[:\\^?[a-z]+:\\]|(?!\\[:)[^\\]\\\\])*\\]))*?\\K(\\[(?!\\^)\\]?(?:(?>\\\\Q(?s:.*?)(?:\\\\E|$))|\\\\[^WQ]|\\[:\\^?[a-z]+:\\]|(?!\\[:)[^\\]\\\\])*\\\\W(?:(?>\\\\Q(?s:.*?)(?:\\\\E|$))|\\\\[^Q]|\\[:\\^?[a-z]+:\\]|(?!\\[:)[^\\]\\\\])*\\])\",\"(?:[^0-9A-Za-z_]|$1)\"),\"\\G(?:[^\\\\\\[]|(?>\\\\Q(?s:.*?)(?:\\\\E|$))|\\\\[^Q]|(?>\\[\\^?\\]?(?:(?>\\\\Q(?s:.*?)(?:\\\\E|$))|\\\\[^Q]|\\[:\\^?[a-z]+:\\]|(?!\\[:)[^\\]\\\\])*\\]))*?\\K(\\[\\^\\]?(?:(?>\\\\Q(?s:.*?)(?:\\\\E|$))|\\\\[^WQ]|\\[:\\^?[a-z]+:\\]|(?!\\[:)[^\\]\\\\])*\\\\W(?:(?>\\\\Q(?s:.*?)(?:\\\\E|$))|\\\\[^Q]|\\[:\\^?[a-z]+:\\]|(?!\\[:)[^\\]\\\\])*\\])\",\"(?:(?=[0-9A-Za-z_])$1)\"),\"\\G(?:[^\\\\]|(?>\\\\Q(?s:.*?)(?:\\\\E|$))|\\\\[^WQ])*\\K\\\\W\",\"\\P{Any}\")),_xlfn.LET(_xlpm._b,IF(ISERROR(FIND(\"\\d\",_xlpm._b)),_xlpm._b,_xlfn.REGEXREPLACE(_xlfn.REGEXREPLACE(_xlpm._b,\"\\G(?:[^\\\\\\[]|\\\\Q(?s:.*?)(?:\\\\E|$)|\\\\[^dQ]|(?>\\[(?:\\^?\\])?(?:\\\\.|\\[:\\^?[a-z]+:\\]|[^\\]\\\\])*\\]))*\\K\\\\d\",\"[0-9]\"),\"\\G(?:[^\\\\]|\\\\Q(?s:.*?)(?:\\\\E|$)|\\\\[^dQ])*\\K\\\\d\",\"0-9\")),_xlfn.LET(_xlpm._b,IF(ISERROR(FIND(\"\\D\",_xlpm._b)),_xlpm._b,_xlfn.REGEXREPLACE(_xlfn.REGEXREPLACE(_xlpm._b,\"\\G(?:[^\\\\\\[]|\\\\Q(?s:.*?)(?:\\\\E|$)|\\\\[^DQ]|(?>\\[(?:\\^?\\])?(?:\\\\.|\\[:\\^?[a-z]+:\\]|[^\\]\\\\])*\\]))*\\K\\\\D\",\"[\\x{0}-\\x{2f}\\x{3a}-\\x{10ffff}]\"),\"\\G(?:[^\\\\]|\\\\Q(?s:.*?)(?:\\\\E|$)|\\\\[^DQ])*\\K\\\\D\",\"\\x{0}-\\x{2f}\\x{3a}-\\x{10ffff}\")),_xlfn.LET(_xlpm._b,IF(ISERROR(FIND(\"\\s\",_xlpm._b)),_xlpm._b,_xlfn.REGEXREPLACE(_xlfn.REGEXREPLACE(_xlpm._b,\"\\G(?:[^\\\\\\[]|\\\\Q(?s:.*?)(?:\\\\E|$)|\\\\[^sQ]|(?>\\[(?:\\^?\\])?(?:\\\\.|\\[:\\^?[a-z]+:\\]|[^\\]\\\\])*\\]))*\\K\\\\s\",\"[\\x{9}-\\x{a}\\x{c}-\\x{d}\\x{20}]\"),\"\\G(?:[^\\\\]|\\\\Q(?s:.*?)(?:\\\\E|$)|\\\\[^sQ])*\\K\\\\s\",\"\\x{9}-\\x{a}\\x{c}-\\x{d}\\x{20}\")),_xlfn.LET(_xlpm._b,IF(ISERROR(FIND(\"\\S\",_xlpm._b)),_xlpm._b,_xlfn.REGEXREPLACE(_xlfn.REGEXREPLACE(_xlpm._b,\"\\G(?:[^\\\\\\[]|\\\\Q(?s:.*?)(?:\\\\E|$)|\\\\[^SQ]|(?>\\[(?:\\^?\\])?(?:\\\\.|\\[:\\^?[a-z]+:\\]|[^\\]\\\\])*\\]))*\\K\\\\S\",\"[\\x{0}-\\x{8}\\x{b}\\x{e}-\\x{1f}\\x{21}-\\x{10ffff}]\"),\"\\G(?:[^\\\\]|\\\\Q(?s:.*?)(?:\\\\E|$)|\\\\[^SQ])*\\K\\\\S\",\"\\x{0}-\\x{8}\\x{b}\\x{e}-\\x{1f}\\x{21}-\\x{10ffff}\")),_xlfn.LET(_xlpm._b,IF(ISERROR(FIND(\"\\b\",_xlpm._b))+ISERROR(FIND(\"\\B\",_xlpm._b))=2,_xlpm._b,_xlfn.REGEXREPLACE(_xlfn.REGEXREPLACE(_xlpm._b,\"\\G(?:[^\\\\\\[]|\\\\Q(?s:.*?)(?:\\\\E|$)|\\\\[^bQ]|(?>\\[(?:\\^?\\])?(?:\\\\.|\\[:\\^?[a-z]+:\\]|[^\\]\\\\])*\\]))*\\K\\\\b\",\"(?-i:(?<![A-Za-z0-9_])(?=[A-Za-z0-9_])|(?<=[A-Za-z0-9_])(?![A-Za-z0-9_]))\"),\"\\G(?:[^\\\\\\[]|\\\\Q(?s:.*?)(?:\\\\E|$)|\\\\[^BQ]|(?>\\[(?:\\^?\\])?(?:\\\\.|\\[:\\^?[a-z]+:\\]|[^\\]\\\\])*\\]))*\\K\\\\B\",\"(?-i:(?<=[A-Za-z0-9_])(?=[A-Za-z0-9_])|(?<![A-Za-z0-9_])(?![A-Za-z0-9_]))\")),_xlfn.LET(_xlpm._b,IF(ISERROR(FIND(\"\\v\",_xlpm._b))+ISERROR(FIND(\"\\V\",_xlpm._b))=2,_xlpm._b,IF(_xlfn.REGEXTEST(_xlpm._b,\"\\G(?:[^\\\\]|\\\\Q(?s:.*?)(?:\\\\E|$)|\\\\[^VQ])*\\K\\\\V\"),#VALUE!,_xlfn.REGEXREPLACE(_xlpm._b,\"\\G(?:[^\\\\]|\\\\Q(?s:.*?)(?:\\\\E|$)|\\\\[^vQ])*\\K\\\\v\",\"\\x{B}\"))),_xlfn.REGEXTEST(IF(ISNUMBER(_xlpm._a)+ISLOGICAL(_xlpm._a),#VALUE!,_xlpm._a),_xlpm._b))))))))))",
    ],
    [
        "_xlfn.LAMBDA(_xlpm._regex_text,_xlpm._regex_pattern,_xlpm._regex_replacement,_xlfn.REGEXREPLACE(IF(ISNUMBER(_xlpm._regex_text)+ISLOGICAL(_xlpm._regex_text),#VALUE!,_xlpm._regex_text),_xlpm._regex_pattern,_xlpm._regex_replacement))",
        "_xlfn.LAMBDA(_xlpm._regex_text,_xlpm._regex_pattern,_xlpm._regex_replacement,_xlfn.LET(_xlpm._regex_pattern,IF(ISERROR(FIND(\"\\v\",_xlpm._regex_pattern))+ISERROR(FIND(\"\\V\",_xlpm._regex_pattern))=2,_xlpm._regex_pattern,IF(_xlfn.REGEXTEST(_xlpm._regex_pattern,\"\\G(?:[^\\\\]|\\\\Q(?s:.*?)(?:\\\\E|$)|\\\\[^VQ])*\\K\\\\V\"),#VALUE!,_xlfn.REGEXREPLACE(_xlpm._regex_pattern,\"\\G(?:[^\\\\]|\\\\Q(?s:.*?)(?:\\\\E|$)|\\\\[^vQ])*\\K\\\\v\",\"\\x{B}\"))),_xlfn.REGEXREPLACE(IF(ISNUMBER(_xlpm._regex_text)+ISLOGICAL(_xlpm._regex_text),#VALUE!,_xlpm._regex_text),_xlpm._regex_pattern,_xlpm._regex_replacement)))",
        "_xlfn.LAMBDA(_xlpm._regex_text,_xlpm._regex_pattern,_xlpm._regex_replacement,_xlfn.LET(_xlpm._regex_pattern,IF(ISERROR(FIND(\"\\b\",_xlpm._regex_pattern))+ISERROR(FIND(\"\\B\",_xlpm._regex_pattern))=2,_xlpm._regex_pattern,_xlfn.REGEXREPLACE(_xlfn.REGEXREPLACE(_xlpm._regex_pattern,\"\\G(?:[^\\\\\\[]|\\\\Q(?s:.*?)(?:\\\\E|$)|\\\\[^bQ]|(?>\\[(?:\\^?\\])?(?:\\\\.|\\[:[a-z]+:\\]|[^\\]\\\\])*\\]))*\\K\\\\b\",\"(?-i:(?<![A-Za-z0-9_])(?=[A-Za-z0-9_])|(?<=[A-Za-z0-9_])(?![A-Za-z0-9_]))\"),\"\\G(?:[^\\\\\\[]|\\\\Q(?s:.*?)(?:\\\\E|$)|\\\\[^BQ]|(?>\\[(?:\\^?\\])?(?:\\\\.|\\[:[a-z]+:\\]|[^\\]\\\\])*\\]))*\\K\\\\B\",\"(?-i:(?<=[A-Za-z0-9_])(?=[A-Za-z0-9_])|(?<![A-Za-z0-9_])(?![A-Za-z0-9_]))\")),_xlfn.LET(_xlpm._regex_pattern,IF(ISERROR(FIND(\"\\v\",_xlpm._regex_pattern))+ISERROR(FIND(\"\\V\",_xlpm._regex_pattern))=2,_xlpm._regex_pattern,IF(_xlfn.REGEXTEST(_xlpm._regex_pattern,\"\\G(?:[^\\\\]|\\\\Q(?s:.*?)(?:\\\\E|$)|\\\\[^VQ])*\\K\\\\V\"),#VALUE!,_xlfn.REGEXREPLACE(_xlpm._regex_pattern,\"\\G(?:[^\\\\]|\\\\Q(?s:.*?)(?:\\\\E|$)|\\\\[^vQ])*\\K\\\\v\",\"\\x{B}\"))),_xlfn.REGEXREPLACE(IF(ISNUMBER(_xlpm._regex_text)+ISLOGICAL(_xlpm._regex_text),#VALUE!,_xlpm._regex_text),_xlpm._regex_pattern,_xlpm._regex_replacement))))",
        "_xlfn.LAMBDA(_xlpm._regex_text,_xlpm._regex_pattern,_xlpm._regex_replacement,_xlfn.LET(_xlpm._regex_pattern,IF(ISERROR(FIND(\"\\d\",_xlpm._regex_pattern)),_xlpm._regex_pattern,_xlfn.REGEXREPLACE(_xlfn.REGEXREPLACE(_xlpm._regex_pattern,\"\\G(?:[^\\\\\\[]|\\\\Q(?s:.*?)(?:\\\\E|$)|\\\\[^dQ]|(?>\\[(?:\\^?\\])?(?:\\\\.|\\[:[a-z]+:\\]|[^\\]\\\\])*\\]))*\\K\\\\d\",\"[0-9]\"),\"\\G(?:[^\\\\]|\\\\Q(?s:.*?)(?:\\\\E|$)|\\\\[^dQ])*\\K\\\\d\",\"0-9\")),_xlfn.LET(_xlpm._regex_pattern,IF(ISERROR(FIND(\"\\D\",_xlpm._regex_pattern)),_xlpm._regex_pattern,_xlfn.REGEXREPLACE(_xlfn.REGEXREPLACE(_xlpm._regex_pattern,\"\\G(?:[^\\\\\\[]|\\\\Q(?s:.*?)(?:\\\\E|$)|\\\\[^DQ]|(?>\\[(?:\\^?\\])?(?:\\\\.|\\[:[a-z]+:\\]|[^\\]\\\\])*\\]))*\\K\\\\D\",\"[\\x{0}-\\x{2f}\\x{3a}-\\x{10ffff}]\"),\"\\G(?:[^\\\\]|\\\\Q(?s:.*?)(?:\\\\E|$)|\\\\[^DQ])*\\K\\\\D\",\"\\x{0}-\\x{2f}\\x{3a}-\\x{10ffff}\")),_xlfn.LET(_xlpm._regex_pattern,IF(ISERROR(FIND(\"\\s\",_xlpm._regex_pattern)),_xlpm._regex_pattern,_xlfn.REGEXREPLACE(_xlfn.REGEXREPLACE(_xlpm._regex_pattern,\"\\G(?:[^\\\\\\[]|\\\\Q(?s:.*?)(?:\\\\E|$)|\\\\[^sQ]|(?>\\[(?:\\^?\\])?(?:\\\\.|\\[:[a-z]+:\\]|[^\\]\\\\])*\\]))*\\K\\\\s\",\"[\\x{9}-\\x{a}\\x{c}-\\x{d}\\x{20}]\"),\"\\G(?:[^\\\\]|\\\\Q(?s:.*?)(?:\\\\E|$)|\\\\[^sQ])*\\K\\\\s\",\"\\x{9}-\\x{a}\\x{c}-\\x{d}\\x{20}\")),_xlfn.LET(_xlpm._regex_pattern,IF(ISERROR(FIND(\"\\S\",_xlpm._regex_pattern)),_xlpm._regex_pattern,_xlfn.REGEXREPLACE(_xlfn.REGEXREPLACE(_xlpm._regex_pattern,\"\\G(?:[^\\\\\\[]|\\\\Q(?s:.*?)(?:\\\\E|$)|\\\\[^SQ]|(?>\\[(?:\\^?\\])?(?:\\\\.|\\[:[a-z]+:\\]|[^\\]\\\\])*\\]))*\\K\\\\S\",\"[\\x{0}-\\x{8}\\x{b}\\x{e}-\\x{1f}\\x{21}-\\x{10ffff}]\"),\"\\G(?:[^\\\\]|\\\\Q(?s:.*?)(?:\\\\E|$)|\\\\[^SQ])*\\K\\\\S\",\"\\x{0}-\\x{8}\\x{b}\\x{e}-\\x{1f}\\x{21}-\\x{10ffff}\")),_xlfn.LET(_xlpm._regex_pattern,IF(ISERROR(FIND(\"\\b\",_xlpm._regex_pattern))+ISERROR(FIND(\"\\B\",_xlpm._regex_pattern))=2,_xlpm._regex_pattern,_xlfn.REGEXREPLACE(_xlfn.REGEXREPLACE(_xlpm._regex_pattern,\"\\G(?:[^\\\\\\[]|\\\\Q(?s:.*?)(?:\\\\E|$)|\\\\[^bQ]|(?>\\[(?:\\^?\\])?(?:\\\\.|\\[:[a-z]+:\\]|[^\\]\\\\])*\\]))*\\K\\\\b\",\"(?-i:(?<![A-Za-z0-9_])(?=[A-Za-z0-9_])|(?<=[A-Za-z0-9_])(?![A-Za-z0-9_]))\"),\"\\G(?:[^\\\\\\[]|\\\\Q(?s:.*?)(?:\\\\E|$)|\\\\[^BQ]|(?>\\[(?:\\^?\\])?(?:\\\\.|\\[:[a-z]+:\\]|[^\\]\\\\])*\\]))*\\K\\\\B\",\"(?-i:(?<=[A-Za-z0-9_])(?=[A-Za-z0-9_])|(?<![A-Za-z0-9_])(?![A-Za-z0-9_]))\")),_xlfn.LET(_xlpm._regex_pattern,IF(ISERROR(FIND(\"\\v\",_xlpm._regex_pattern))+ISERROR(FIND(\"\\V\",_xlpm._regex_pattern))=2,_xlpm._regex_pattern,IF(_xlfn.REGEXTEST(_xlpm._regex_pattern,\"\\G(?:[^\\\\]|\\\\Q(?s:.*?)(?:\\\\E|$)|\\\\[^VQ])*\\K\\\\V\"),#VALUE!,_xlfn.REGEXREPLACE(_xlpm._regex_pattern,\"\\G(?:[^\\\\]|\\\\Q(?s:.*?)(?:\\\\E|$)|\\\\[^vQ])*\\K\\\\v\",\"\\x{B}\"))),_xlfn.REGEXREPLACE(IF(ISNUMBER(_xlpm._regex_text)+ISLOGICAL(_xlpm._regex_text),#VALUE!,_xlpm._regex_text),_xlpm._regex_pattern,_xlpm._regex_replacement))))))))",
        "_xlfn.LAMBDA(_xlpm._regex_text,_xlpm._regex_pattern,_xlpm._regex_replacement,_xlfn.LET(_xlpm._regex_pattern,IF(ISERROR(FIND(\"\\d\",_xlpm._regex_pattern)),_xlpm._regex_pattern,_xlfn.REGEXREPLACE(_xlfn.REGEXREPLACE(_xlpm._regex_pattern,\"\\G(?:[^\\\\\\[]|\\\\Q(?s:.*?)(?:\\\\E|$)|\\\\[^dQ]|(?>\\[(?:\\^?\\])?(?:\\\\.|\\[:\\^?[a-z]+:\\]|[^\\]\\\\])*\\]))*\\K\\\\d\",\"[0-9]\"),\"\\G(?:[^\\\\]|\\\\Q(?s:.*?)(?:\\\\E|$)|\\\\[^dQ])*\\K\\\\d\",\"0-9\")),_xlfn.LET(_xlpm._regex_pattern,IF(ISERROR(FIND(\"\\D\",_xlpm._regex_pattern)),_xlpm._regex_pattern,_xlfn.REGEXREPLACE(_xlfn.REGEXREPLACE(_xlpm._regex_pattern,\"\\G(?:[^\\\\\\[]|\\\\Q(?s:.*?)(?:\\\\E|$)|\\\\[^DQ]|(?>\\[(?:\\^?\\])?(?:\\\\.|\\[:\\^?[a-z]+:\\]|[^\\]\\\\])*\\]))*\\K\\\\D\",\"[\\x{0}-\\x{2f}\\x{3a}-\\x{10ffff}]\"),\"\\G(?:[^\\\\]|\\\\Q(?s:.*?)(?:\\\\E|$)|\\\\[^DQ])*\\K\\\\D\",\"\\x{0}-\\x{2f}\\x{3a}-\\x{10ffff}\")),_xlfn.LET(_xlpm._regex_pattern,IF(ISERROR(FIND(\"\\s\",_xlpm._regex_pattern)),_xlpm._regex_pattern,_xlfn.REGEXREPLACE(_xlfn.REGEXREPLACE(_xlpm._regex_pattern,\"\\G(?:[^\\\\\\[]|\\\\Q(?s:.*?)(?:\\\\E|$)|\\\\[^sQ]|(?>\\[(?:\\^?\\])?(?:\\\\.|\\[:\\^?[a-z]+:\\]|[^\\]\\\\])*\\]))*\\K\\\\s\",\"[\\x{9}-\\x{a}\\x{c}-\\x{d}\\x{20}]\"),\"\\G(?:[^\\\\]|\\\\Q(?s:.*?)(?:\\\\E|$)|\\\\[^sQ])*\\K\\\\s\",\"\\x{9}-\\x{a}\\x{c}-\\x{d}\\x{20}\")),_xlfn.LET(_xlpm._regex_pattern,IF(ISERROR(FIND(\"\\S\",_xlpm._regex_pattern)),_xlpm._regex_pattern,_xlfn.REGEXREPLACE(_xlfn.REGEXREPLACE(_xlpm._regex_pattern,\"\\G(?:[^\\\\\\[]|\\\\Q(?s:.*?)(?:\\\\E|$)|\\\\[^SQ]|(?>\\[(?:\\^?\\])?(?:\\\\.|\\[:\\^?[a-z]+:\\]|[^\\]\\\\])*\\]))*\\K\\\\S\",\"[\\x{0}-\\x{8}\\x{b}\\x{e}-\\x{1f}\\x{21}-\\x{10ffff}]\"),\"\\G(?:[^\\\\]|\\\\Q(?s:.*?)(?:\\\\E|$)|\\\\[^SQ])*\\K\\\\S\",\"\\x{0}-\\x{8}\\x{b}\\x{e}-\\x{1f}\\x{21}-\\x{10ffff}\")),_xlfn.LET(_xlpm._regex_pattern,IF(ISERROR(FIND(\"\\b\",_xlpm._regex_pattern))+ISERROR(FIND(\"\\B\",_xlpm._regex_pattern))=2,_xlpm._regex_pattern,_xlfn.REGEXREPLACE(_xlfn.REGEXREPLACE(_xlpm._regex_pattern,\"\\G(?:[^\\\\\\[]|\\\\Q(?s:.*?)(?:\\\\E|$)|\\\\[^bQ]|(?>\\[(?:\\^?\\])?(?:\\\\.|\\[:\\^?[a-z]+:\\]|[^\\]\\\\])*\\]))*\\K\\\\b\",\"(?-i:(?<![A-Za-z0-9_])(?=[A-Za-z0-9_])|(?<=[A-Za-z0-9_])(?![A-Za-z0-9_]))\"),\"\\G(?:[^\\\\\\[]|\\\\Q(?s:.*?)(?:\\\\E|$)|\\\\[^BQ]|(?>\\[(?:\\^?\\])?(?:\\\\.|\\[:\\^?[a-z]+:\\]|[^\\]\\\\])*\\]))*\\K\\\\B\",\"(?-i:(?<=[A-Za-z0-9_])(?=[A-Za-z0-9_])|(?<![A-Za-z0-9_])(?![A-Za-z0-9_]))\")),_xlfn.LET(_xlpm._regex_pattern,IF(ISERROR(FIND(\"\\v\",_xlpm._regex_pattern))+ISERROR(FIND(\"\\V\",_xlpm._regex_pattern))=2,_xlpm._regex_pattern,IF(_xlfn.REGEXTEST(_xlpm._regex_pattern,\"\\G(?:[^\\\\]|\\\\Q(?s:.*?)(?:\\\\E|$)|\\\\[^VQ])*\\K\\\\V\"),#VALUE!,_xlfn.REGEXREPLACE(_xlpm._regex_pattern,\"\\G(?:[^\\\\]|\\\\Q(?s:.*?)(?:\\\\E|$)|\\\\[^vQ])*\\K\\\\v\",\"\\x{B}\"))),_xlfn.REGEXREPLACE(IF(ISNUMBER(_xlpm._regex_text)+ISLOGICAL(_xlpm._regex_text),#VALUE!,_xlpm._regex_text),_xlpm._regex_pattern,_xlpm._regex_replacement))))))))",
        "_xlfn.LAMBDA(_xlpm._regex_text,_xlpm._regex_pattern,_xlpm._regex_replacement,_xlfn.LET(_xlpm._regex_pattern,IF(ISERROR(FIND(\"\\w\",_xlpm._regex_pattern)),_xlpm._regex_pattern,_xlfn.REGEXREPLACE(_xlfn.REGEXREPLACE(_xlpm._regex_pattern,\"\\G(?:[^\\\\\\[]|(?>\\\\Q(?s:.*?)(?:\\\\E|$))|\\\\[^wQ]|(?>\\[\\^?\\]?(?:(?>\\\\Q(?s:.*?)(?:\\\\E|$))|\\\\[^Q]|\\[:\\^?[a-z]+:\\]|(?!\\[:)[^\\]\\\\])*\\]))*\\K\\\\w\",\"[0-9A-Za-z_]\"),\"\\G(?:[^\\\\]|(?>\\\\Q(?s:.*?)(?:\\\\E|$))|\\\\[^wQ])*\\K\\\\w\",\"0-9A-Za-z_\")),_xlfn.LET(_xlpm._regex_pattern,IF(ISERROR(FIND(\"\\W\",_xlpm._regex_pattern)),_xlpm._regex_pattern,_xlfn.REGEXREPLACE(_xlfn.REGEXREPLACE(_xlfn.REGEXREPLACE(_xlfn.REGEXREPLACE(_xlpm._regex_pattern,\"\\G(?:[^\\\\\\[]|(?>\\\\Q(?s:.*?)(?:\\\\E|$))|\\\\[^WQ]|(?>\\[\\^?\\]?(?:(?>\\\\Q(?s:.*?)(?:\\\\E|$))|\\\\[^Q]|\\[:\\^?[a-z]+:\\]|(?!\\[:)[^\\]\\\\])*\\]))*\\K\\\\W\",\"[^0-9A-Za-z_]\"),\"\\G(?:[^\\\\\\[]|(?>\\\\Q(?s:.*?)(?:\\\\E|$))|\\\\[^Q]|(?>\\[\\^?\\]?(?:(?>\\\\Q(?s:.*?)(?:\\\\E|$))|\\\\[^Q]|\\[:\\^?[a-z]+:\\]|(?!\\[:)[^\\]\\\\])*\\]))*?\\K(\\[(?!\\^)\\]?(?:(?>\\\\Q(?s:.*?)(?:\\\\E|$))|\\\\[^WQ]|\\[:\\^?[a-z]+:\\]|(?!\\[:)[^\\]\\\\])*\\\\W(?:(?>\\\\Q(?s:.*?)(?:\\\\E|$))|\\\\[^Q]|\\[:\\^?[a-z]+:\\]|(?!\\[:)[^\\]\\\\])*\\])\",\"(?:[^0-9A-Za-z_]|$1)\"),\"\\G(?:[^\\\\\\[]|(?>\\\\Q(?s:.*?)(?:\\\\E|$))|\\\\[^Q]|(?>\\[\\^?\\]?(?:(?>\\\\Q(?s:.*?)(?:\\\\E|$))|\\\\[^Q]|\\[:\\^?[a-z]+:\\]|(?!\\[:)[^\\]\\\\])*\\]))*?\\K(\\[\\^\\]?(?:(?>\\\\Q(?s:.*?)(?:\\\\E|$))|\\\\[^WQ]|\\[:\\^?[a-z]+:\\]|(?!\\[:)[^\\]\\\\])*\\\\W(?:(?>\\\\Q(?s:.*?)(?:\\\\E|$))|\\\\[^Q]|\\[:\\^?[a-z]+:\\]|(?!\\[:)[^\\]\\\\])*\\])\",\"(?:(?=[0-9A-Za-z_])$1)\"),\"\\G(?:[^\\\\]|(?>\\\\Q(?s:.*?)(?:\\\\E|$))|\\\\[^WQ])*\\K\\\\W\",\"\\P{Any}\")),_xlfn.LET(_xlpm._regex_pattern,IF(ISERROR(FIND(\"\\d\",_xlpm._regex_pattern)),_xlpm._regex_pattern,_xlfn.REGEXREPLACE(_xlfn.REGEXREPLACE(_xlpm._regex_pattern,\"\\G(?:[^\\\\\\[]|\\\\Q(?s:.*?)(?:\\\\E|$)|\\\\[^dQ]|(?>\\[(?:\\^?\\])?(?:\\\\.|\\[:\\^?[a-z]+:\\]|[^\\]\\\\])*\\]))*\\K\\\\d\",\"[0-9]\"),\"\\G(?:[^\\\\]|\\\\Q(?s:.*?)(?:\\\\E|$)|\\\\[^dQ])*\\K\\\\d\",\"0-9\")),_xlfn.LET(_xlpm._regex_pattern,IF(ISERROR(FIND(\"\\D\",_xlpm._regex_pattern)),_xlpm._regex_pattern,_xlfn.REGEXREPLACE(_xlfn.REGEXREPLACE(_xlpm._regex_pattern,\"\\G(?:[^\\\\\\[]|\\\\Q(?s:.*?)(?:\\\\E|$)|\\\\[^DQ]|(?>\\[(?:\\^?\\])?(?:\\\\.|\\[:\\^?[a-z]+:\\]|[^\\]\\\\])*\\]))*\\K\\\\D\",\"[\\x{0}-\\x{2f}\\x{3a}-\\x{10ffff}]\"),\"\\G(?:[^\\\\]|\\\\Q(?s:.*?)(?:\\\\E|$)|\\\\[^DQ])*\\K\\\\D\",\"\\x{0}-\\x{2f}\\x{3a}-\\x{10ffff}\")),_xlfn.LET(_xlpm._regex_pattern,IF(ISERROR(FIND(\"\\s\",_xlpm._regex_pattern)),_xlpm._regex_pattern,_xlfn.REGEXREPLACE(_xlfn.REGEXREPLACE(_xlpm._regex_pattern,\"\\G(?:[^\\\\\\[]|\\\\Q(?s:.*?)(?:\\\\E|$)|\\\\[^sQ]|(?>\\[(?:\\^?\\])?(?:\\\\.|\\[:\\^?[a-z]+:\\]|[^\\]\\\\])*\\]))*\\K\\\\s\",\"[\\x{9}-\\x{a}\\x{c}-\\x{d}\\x{20}]\"),\"\\G(?:[^\\\\]|\\\\Q(?s:.*?)(?:\\\\E|$)|\\\\[^sQ])*\\K\\\\s\",\"\\x{9}-\\x{a}\\x{c}-\\x{d}\\x{20}\")),_xlfn.LET(_xlpm._regex_pattern,IF(ISERROR(FIND(\"\\S\",_xlpm._regex_pattern)),_xlpm._regex_pattern,_xlfn.REGEXREPLACE(_xlfn.REGEXREPLACE(_xlpm._regex_pattern,\"\\G(?:[^\\\\\\[]|\\\\Q(?s:.*?)(?:\\\\E|$)|\\\\[^SQ]|(?>\\[(?:\\^?\\])?(?:\\\\.|\\[:\\^?[a-z]+:\\]|[^\\]\\\\])*\\]))*\\K\\\\S\",\"[\\x{0}-\\x{8}\\x{b}\\x{e}-\\x{1f}\\x{21}-\\x{10ffff}]\"),\"\\G(?:[^\\\\]|\\\\Q(?s:.*?)(?:\\\\E|$)|\\\\[^SQ])*\\K\\\\S\",\"\\x{0}-\\x{8}\\x{b}\\x{e}-\\x{1f}\\x{21}-\\x{10ffff}\")),_xlfn.LET(_xlpm._regex_pattern,IF(ISERROR(FIND(\"\\b\",_xlpm._regex_pattern))+ISERROR(FIND(\"\\B\",_xlpm._regex_pattern))=2,_xlpm._regex_pattern,_xlfn.REGEXREPLACE(_xlfn.REGEXREPLACE(_xlpm._regex_pattern,\"\\G(?:[^\\\\\\[]|\\\\Q(?s:.*?)(?:\\\\E|$)|\\\\[^bQ]|(?>\\[(?:\\^?\\])?(?:\\\\.|\\[:\\^?[a-z]+:\\]|[^\\]\\\\])*\\]))*\\K\\\\b\",\"(?-i:(?<![A-Za-z0-9_])(?=[A-Za-z0-9_])|(?<=[A-Za-z0-9_])(?![A-Za-z0-9_]))\"),\"\\G(?:[^\\\\\\[]|\\\\Q(?s:.*?)(?:\\\\E|$)|\\\\[^BQ]|(?>\\[(?:\\^?\\])?(?:\\\\.|\\[:\\^?[a-z]+:\\]|[^\\]\\\\])*\\]))*\\K\\\\B\",\"(?-i:(?<=[A-Za-z0-9_])(?=[A-Za-z0-9_])|(?<![A-Za-z0-9_])(?![A-Za-z0-9_]))\")),_xlfn.LET(_xlpm._regex_pattern,IF(ISERROR(FIND(\"\\v\",_xlpm._regex_pattern))+ISERROR(FIND(\"\\V\",_xlpm._regex_pattern))=2,_xlpm._regex_pattern,IF(_xlfn.REGEXTEST(_xlpm._regex_pattern,\"\\G(?:[^\\\\]|\\\\Q(?s:.*?)(?:\\\\E|$)|\\\\[^VQ])*\\K\\\\V\"),#VALUE!,_xlfn.REGEXREPLACE(_xlpm._regex_pattern,\"\\G(?:[^\\\\]|\\\\Q(?s:.*?)(?:\\\\E|$)|\\\\[^vQ])*\\K\\\\v\",\"\\x{B}\"))),_xlfn.REGEXREPLACE(IF(ISNUMBER(_xlpm._regex_text)+ISLOGICAL(_xlpm._regex_text),#VALUE!,_xlpm._regex_text),_xlpm._regex_pattern,_xlpm._regex_replacement))))))))))",
        "_xlfn.LAMBDA(_xlpm._regex_text,_xlpm._regex_pattern,_xlpm._regex_replacement,_xlfn.LET(_xlpm._regex_pattern,IF(_xlfn.REGEXTEST(_xlpm._regex_pattern,IF(_xlfn.REGEXTEST(_xlpm._regex_pattern,\"\\\\(?:[ceghijklmoquyEFGHIJKLMNORTUVXYZ1-9]|[^\\x00-\\x7F])\"),\"\\G(?:(?>\\\\Q(?s:.*?)(?:\\\\E|$))|\\\\[^Q]|[^\\\\])*?\\K\\\\(?:[A-Za-z](?<![aAfntvrbBdDsSwWCpPQxz])|[1-7](?![0-7])|[89]|[^\\x00-\\x7F])\",\"(?!)\"))+_xlfn.REGEXTEST(_xlpm._regex_pattern,IF(_xlfn.REGEXTEST(_xlpm._regex_pattern,\"\\(\\?(?!:|P<|<(?![=!])|[imsU]+(?:-[imsU]+)?[):]|-[imsU]+[):])|\\(\\*\")+_xlfn.REGEXTEST(_xlpm._regex_pattern,\"[*+?}][*+?]\")+_xlfn.REGEXTEST(_xlpm._regex_pattern,\"\\[(?s:.*)\\\\[bB]\"),\"\\G(?:(?>\\\\Q(?s:.*?)(?:\\\\E|$))|\\\\[^Q]|(?>\\[\\^?\\]?(?:(?>\\\\Q(?s:.*?)(?:\\\\E|$))|\\\\[^Q]|\\[:\\^?[a-z]+:\\]|(?!\\[:)[^\\]\\\\])*\\])|[^\\[\\\\])*?\\K(?:(?:\\(\\?(?!:|P<|<(?![=!])|[imsU]+(?:-[imsU]+)?[):]|-[imsU]+[):])|\\(\\*)|(?:[*+?]|\\{(?:0|[1-9][0-9]*)(?:,(?:0|[1-9][0-9]*)?)?\\})(?:[*+]|\\?[?*+])|\\[\\^?\\]?(?:(?>\\\\Q(?s:.*?)(?:\\\\E|$))|\\\\[^Q]|\\[:\\^?[a-z]+:\\]|(?!\\[:)[^\\]\\\\])*?\\\\[bB])\",\"(?!)\")),#VALUE!,IF(ISERROR(FIND(\"\\w\",_xlpm._regex_pattern)),_xlpm._regex_pattern,_xlfn.REGEXREPLACE(_xlfn.REGEXREPLACE(_xlpm._regex_pattern,\"\\G(?:[^\\\\\\[]|(?>\\\\Q(?s:.*?)(?:\\\\E|$))|\\\\[^wQ]|(?>\\[\\^?\\]?(?:(?>\\\\Q(?s:.*?)(?:\\\\E|$))|\\\\[^Q]|\\[:\\^?[a-z]+:\\]|(?!\\[:)[^\\]\\\\])*\\]))*\\K\\\\w\",\"[0-9A-Za-z_]\"),\"\\G(?:[^\\\\]|(?>\\\\Q(?s:.*?)(?:\\\\E|$))|\\\\[^wQ])*\\K\\\\w\",\"0-9A-Za-z_\"))),_xlfn.LET(_xlpm._regex_pattern,IF(ISERROR(FIND(\"\\W\",_xlpm._regex_pattern)),_xlpm._regex_pattern,_xlfn.REGEXREPLACE(_xlfn.REGEXREPLACE(_xlfn.REGEXREPLACE(_xlfn.REGEXREPLACE(_xlpm._regex_pattern,\"\\G(?:[^\\\\\\[]|(?>\\\\Q(?s:.*?)(?:\\\\E|$))|\\\\[^WQ]|(?>\\[\\^?\\]?(?:(?>\\\\Q(?s:.*?)(?:\\\\E|$))|\\\\[^Q]|\\[:\\^?[a-z]+:\\]|(?!\\[:)[^\\]\\\\])*\\]))*\\K\\\\W\",\"[^0-9A-Za-z_]\"),\"\\G(?:[^\\\\\\[]|(?>\\\\Q(?s:.*?)(?:\\\\E|$))|\\\\[^Q]|(?>\\[\\^?\\]?(?:(?>\\\\Q(?s:.*?)(?:\\\\E|$))|\\\\[^Q]|\\[:\\^?[a-z]+:\\]|(?!\\[:)[^\\]\\\\])*\\]))*?\\K(\\[(?!\\^)\\]?(?:(?>\\\\Q(?s:.*?)(?:\\\\E|$))|\\\\[^WQ]|\\[:\\^?[a-z]+:\\]|(?!\\[:)[^\\]\\\\])*\\\\W(?:(?>\\\\Q(?s:.*?)(?:\\\\E|$))|\\\\[^Q]|\\[:\\^?[a-z]+:\\]|(?!\\[:)[^\\]\\\\])*\\])\",\"(?:[^0-9A-Za-z_]|$1)\"),\"\\G(?:[^\\\\\\[]|(?>\\\\Q(?s:.*?)(?:\\\\E|$))|\\\\[^Q]|(?>\\[\\^?\\]?(?:(?>\\\\Q(?s:.*?)(?:\\\\E|$))|\\\\[^Q]|\\[:\\^?[a-z]+:\\]|(?!\\[:)[^\\]\\\\])*\\]))*?\\K(\\[\\^\\]?(?:(?>\\\\Q(?s:.*?)(?:\\\\E|$))|\\\\[^WQ]|\\[:\\^?[a-z]+:\\]|(?!\\[:)[^\\]\\\\])*\\\\W(?:(?>\\\\Q(?s:.*?)(?:\\\\E|$))|\\\\[^Q]|\\[:\\^?[a-z]+:\\]|(?!\\[:)[^\\]\\\\])*\\])\",\"(?:(?=[0-9A-Za-z_])$1)\"),\"\\G(?:[^\\\\]|(?>\\\\Q(?s:.*?)(?:\\\\E|$))|\\\\[^WQ])*\\K\\\\W\",\"\\P{Any}\")),_xlfn.LET(_xlpm._regex_pattern,IF(ISERROR(FIND(\"\\d\",_xlpm._regex_pattern)),_xlpm._regex_pattern,_xlfn.REGEXREPLACE(_xlfn.REGEXREPLACE(_xlpm._regex_pattern,\"\\G(?:[^\\\\\\[]|\\\\Q(?s:.*?)(?:\\\\E|$)|\\\\[^dQ]|(?>\\[(?:\\^?\\])?(?:\\\\.|\\[:\\^?[a-z]+:\\]|[^\\]\\\\])*\\]))*\\K\\\\d\",\"[0-9]\"),\"\\G(?:[^\\\\]|\\\\Q(?s:.*?)(?:\\\\E|$)|\\\\[^dQ])*\\K\\\\d\",\"0-9\")),_xlfn.LET(_xlpm._regex_pattern,IF(ISERROR(FIND(\"\\D\",_xlpm._regex_pattern)),_xlpm._regex_pattern,_xlfn.REGEXREPLACE(_xlfn.REGEXREPLACE(_xlpm._regex_pattern,\"\\G(?:[^\\\\\\[]|\\\\Q(?s:.*?)(?:\\\\E|$)|\\\\[^DQ]|(?>\\[(?:\\^?\\])?(?:\\\\.|\\[:\\^?[a-z]+:\\]|[^\\]\\\\])*\\]))*\\K\\\\D\",\"[\\x{0}-\\x{2f}\\x{3a}-\\x{10ffff}]\"),\"\\G(?:[^\\\\]|\\\\Q(?s:.*?)(?:\\\\E|$)|\\\\[^DQ])*\\K\\\\D\",\"\\x{0}-\\x{2f}\\x{3a}-\\x{10ffff}\")),_xlfn.LET(_xlpm._regex_pattern,IF(ISERROR(FIND(\"\\s\",_xlpm._regex_pattern)),_xlpm._regex_pattern,_xlfn.REGEXREPLACE(_xlfn.REGEXREPLACE(_xlpm._regex_pattern,\"\\G(?:[^\\\\\\[]|\\\\Q(?s:.*?)(?:\\\\E|$)|\\\\[^sQ]|(?>\\[(?:\\^?\\])?(?:\\\\.|\\[:\\^?[a-z]+:\\]|[^\\]\\\\])*\\]))*\\K\\\\s\",\"[\\x{9}-\\x{a}\\x{c}-\\x{d}\\x{20}]\"),\"\\G(?:[^\\\\]|\\\\Q(?s:.*?)(?:\\\\E|$)|\\\\[^sQ])*\\K\\\\s\",\"\\x{9}-\\x{a}\\x{c}-\\x{d}\\x{20}\")),_xlfn.LET(_xlpm._regex_pattern,IF(ISERROR(FIND(\"\\S\",_xlpm._regex_pattern)),_xlpm._regex_pattern,_xlfn.REGEXREPLACE(_xlfn.REGEXREPLACE(_xlpm._regex_pattern,\"\\G(?:[^\\\\\\[]|\\\\Q(?s:.*?)(?:\\\\E|$)|\\\\[^SQ]|(?>\\[(?:\\^?\\])?(?:\\\\.|\\[:\\^?[a-z]+:\\]|[^\\]\\\\])*\\]))*\\K\\\\S\",\"[\\x{0}-\\x{8}\\x{b}\\x{e}-\\x{1f}\\x{21}-\\x{10ffff}]\"),\"\\G(?:[^\\\\]|\\\\Q(?s:.*?)(?:\\\\E|$)|\\\\[^SQ])*\\K\\\\S\",\"\\x{0}-\\x{8}\\x{b}\\x{e}-\\x{1f}\\x{21}-\\x{10ffff}\")),_xlfn.LET(_xlpm._regex_pattern,IF(ISERROR(FIND(\"\\b\",_xlpm._regex_pattern))+ISERROR(FIND(\"\\B\",_xlpm._regex_pattern))=2,_xlpm._regex_pattern,_xlfn.REGEXREPLACE(_xlfn.REGEXREPLACE(_xlpm._regex_pattern,\"\\G(?:[^\\\\\\[]|\\\\Q(?s:.*?)(?:\\\\E|$)|\\\\[^bQ]|(?>\\[(?:\\^?\\])?(?:\\\\.|\\[:\\^?[a-z]+:\\]|[^\\]\\\\])*\\]))*\\K\\\\b\",\"(?-i:(?<![A-Za-z0-9_])(?=[A-Za-z0-9_])|(?<=[A-Za-z0-9_])(?![A-Za-z0-9_]))\"),\"\\G(?:[^\\\\\\[]|\\\\Q(?s:.*?)(?:\\\\E|$)|\\\\[^BQ]|(?>\\[(?:\\^?\\])?(?:\\\\.|\\[:\\^?[a-z]+:\\]|[^\\]\\\\])*\\]))*\\K\\\\B\",\"(?-i:(?<=[A-Za-z0-9_])(?=[A-Za-z0-9_])|(?<![A-Za-z0-9_])(?![A-Za-z0-9_]))\")),_xlfn.LET(_xlpm._regex_pattern,IF(ISERROR(FIND(\"\\v\",_xlpm._regex_pattern))+ISERROR(FIND(\"\\V\",_xlpm._regex_pattern))=2,_xlpm._regex_pattern,IF(_xlfn.REGEXTEST(_xlpm._regex_pattern,\"\\G(?:[^\\\\]|\\\\Q(?s:.*?)(?:\\\\E|$)|\\\\[^VQ])*\\K\\\\V\"),#VALUE!,_xlfn.REGEXREPLACE(_xlpm._regex_pattern,\"\\G(?:[^\\\\]|\\\\Q(?s:.*?)(?:\\\\E|$)|\\\\[^vQ])*\\K\\\\v\",\"\\x{B}\"))),_xlfn.REGEXREPLACE(IF(ISNUMBER(_xlpm._regex_text)+ISLOGICAL(_xlpm._regex_text),#VALUE!,_xlpm._regex_text),_xlpm._regex_pattern,_xlpm._regex_replacement))))))))))",
        "_xlfn.LAMBDA(_xlpm._regex_text,_xlpm._regex_pattern,_xlpm._regex_replacement,_xlfn.LET(_xlpm._regex_pattern,_xlfn.REGEXREPLACE(IF(_xlfn.REGEXTEST(_xlpm._regex_pattern,IF(_xlfn.REGEXTEST(_xlpm._regex_pattern,\"\\\\(?:[ceghijklmoquyEFGHIJKLMNORTUVXYZ1-9]|[^\\x00-\\x7F])\"),\"\\G(?:(?>\\\\Q(?s:.*?)(?:\\\\E|$))|\\\\[^Q]|[^\\\\])*?\\K\\\\(?:[A-Za-z](?<![aAfntvrbBdDsSwWCpPQxz])|[1-7](?![0-7])|[89]|[^\\x00-\\x7F])\",\"(?!)\"))+_xlfn.REGEXTEST(_xlpm._regex_pattern,IF(_xlfn.REGEXTEST(_xlpm._regex_pattern,\"\\(\\?(?!:|P<|<(?![=!])|[imsU]+(?:-[imsU]+)?[):]|-[imsU]+[):])|\\(\\*\")+_xlfn.REGEXTEST(_xlpm._regex_pattern,\"[*+?}][*+?]\")+_xlfn.REGEXTEST(_xlpm._regex_pattern,\"\\[(?s:.*)\\\\[AbBCQz]\"),\"\\G(?:(?>\\\\Q(?s:.*?)(?:\\\\E|$))|\\\\[^Q]|(?>\\[\\^?\\]?(?:(?>\\\\Q(?s:.*?)(?:\\\\E|$))|\\\\[^Q]|\\[:\\^?[a-z]+:\\]|(?!\\[:)[^\\]\\\\])*\\])|[^\\[\\\\])*?\\K(?:(?:\\(\\?(?!:|P<|<(?![=!])|[imsU]+(?:-[imsU]+)?[):]|-[imsU]+[):])|\\(\\*)|(?:[*+?]|\\{(?:0|[1-9][0-9]*)(?:,(?:0|[1-9][0-9]*)?)?\\})(?:[*+]|\\?[?*+])|\\[\\^?\\]?(?:(?>\\\\Q(?s:.*?)(?:\\\\E|$))|\\\\[^Q]|\\[:\\^?[a-z]+:\\]|(?!\\[:)[^\\]\\\\])*?\\\\[AbBCQz])\",\"(?!)\")),#VALUE!,IF(ISERROR(FIND(\"\\w\",_xlpm._regex_pattern)),_xlpm._regex_pattern,_xlfn.REGEXREPLACE(_xlfn.REGEXREPLACE(_xlpm._regex_pattern,\"\\G(?:[^\\\\\\[]|(?>\\\\Q(?s:.*?)(?:\\\\E|$))|\\\\[^wQ]|(?>\\[\\^?\\]?(?:(?>\\\\Q(?s:.*?)(?:\\\\E|$))|\\\\[^Q]|\\[:\\^?[a-z]+:\\]|(?!\\[:)[^\\]\\\\])*\\]))*\\K\\\\w\",\"[0-9A-Za-z_]\"),\"\\G(?:[^\\\\]|(?>\\\\Q(?s:.*?)(?:\\\\E|$))|\\\\[^wQ])*\\K\\\\w\",\"0-9A-Za-z_\"))),IF(_xlfn.REGEXTEST(_xlpm._regex_pattern,\"\\\\[0-7]\"),\"\\G(?:[^\\\\]|(?>\\\\Q(?s:.*?)(?:\\\\E|$))|\\\\[^Q])*?\\K\\\\([0-7]{2,3}|0)\",\"(?!)\"),\"\\o{$1}\"),_xlfn.LET(_xlpm._regex_pattern,IF(ISERROR(FIND(\"\\W\",_xlpm._regex_pattern)),_xlpm._regex_pattern,_xlfn.REGEXREPLACE(_xlfn.REGEXREPLACE(_xlfn.REGEXREPLACE(_xlfn.REGEXREPLACE(_xlpm._regex_pattern,\"\\G(?:[^\\\\\\[]|(?>\\\\Q(?s:.*?)(?:\\\\E|$))|\\\\[^WQ]|(?>\\[\\^?\\]?(?:(?>\\\\Q(?s:.*?)(?:\\\\E|$))|\\\\[^Q]|\\[:\\^?[a-z]+:\\]|(?!\\[:)[^\\]\\\\])*\\]))*\\K\\\\W\",\"[^0-9A-Za-z_]\"),\"\\G(?:[^\\\\\\[]|(?>\\\\Q(?s:.*?)(?:\\\\E|$))|\\\\[^Q]|(?>\\[\\^?\\]?(?:(?>\\\\Q(?s:.*?)(?:\\\\E|$))|\\\\[^Q]|\\[:\\^?[a-z]+:\\]|(?!\\[:)[^\\]\\\\])*\\]))*?\\K(\\[(?!\\^)\\]?(?:(?>\\\\Q(?s:.*?)(?:\\\\E|$))|\\\\[^WQ]|\\[:\\^?[a-z]+:\\]|(?!\\[:)[^\\]\\\\])*\\\\W(?:(?>\\\\Q(?s:.*?)(?:\\\\E|$))|\\\\[^Q]|\\[:\\^?[a-z]+:\\]|(?!\\[:)[^\\]\\\\])*\\])\",\"(?:[^0-9A-Za-z_]|$1)\"),\"\\G(?:[^\\\\\\[]|(?>\\\\Q(?s:.*?)(?:\\\\E|$))|\\\\[^Q]|(?>\\[\\^?\\]?(?:(?>\\\\Q(?s:.*?)(?:\\\\E|$))|\\\\[^Q]|\\[:\\^?[a-z]+:\\]|(?!\\[:)[^\\]\\\\])*\\]))*?\\K(\\[\\^\\]?(?:(?>\\\\Q(?s:.*?)(?:\\\\E|$))|\\\\[^WQ]|\\[:\\^?[a-z]+:\\]|(?!\\[:)[^\\]\\\\])*\\\\W(?:(?>\\\\Q(?s:.*?)(?:\\\\E|$))|\\\\[^Q]|\\[:\\^?[a-z]+:\\]|(?!\\[:)[^\\]\\\\])*\\])\",\"(?:(?=[0-9A-Za-z_])$1)\"),\"\\G(?:[^\\\\]|(?>\\\\Q(?s:.*?)(?:\\\\E|$))|\\\\[^WQ])*\\K\\\\W\",\"\\P{Any}\")),_xlfn.LET(_xlpm._regex_pattern,IF(ISERROR(FIND(\"\\d\",_xlpm._regex_pattern)),_xlpm._regex_pattern,_xlfn.REGEXREPLACE(_xlfn.REGEXREPLACE(_xlpm._regex_pattern,\"\\G(?:[^\\\\\\[]|\\\\Q(?s:.*?)(?:\\\\E|$)|\\\\[^dQ]|(?>\\[(?:\\^?\\])?(?:\\\\.|\\[:\\^?[a-z]+:\\]|[^\\]\\\\])*\\]))*\\K\\\\d\",\"[0-9]\"),\"\\G(?:[^\\\\]|\\\\Q(?s:.*?)(?:\\\\E|$)|\\\\[^dQ])*\\K\\\\d\",\"0-9\")),_xlfn.LET(_xlpm._regex_pattern,IF(ISERROR(FIND(\"\\D\",_xlpm._regex_pattern)),_xlpm._regex_pattern,_xlfn.REGEXREPLACE(_xlfn.REGEXREPLACE(_xlpm._regex_pattern,\"\\G(?:[^\\\\\\[]|\\\\Q(?s:.*?)(?:\\\\E|$)|\\\\[^DQ]|(?>\\[(?:\\^?\\])?(?:\\\\.|\\[:\\^?[a-z]+:\\]|[^\\]\\\\])*\\]))*\\K\\\\D\",\"[\\x{0}-\\x{2f}\\x{3a}-\\x{10ffff}]\"),\"\\G(?:[^\\\\]|\\\\Q(?s:.*?)(?:\\\\E|$)|\\\\[^DQ])*\\K\\\\D\",\"\\x{0}-\\x{2f}\\x{3a}-\\x{10ffff}\")),_xlfn.LET(_xlpm._regex_pattern,IF(ISERROR(FIND(\"\\s\",_xlpm._regex_pattern)),_xlpm._regex_pattern,_xlfn.REGEXREPLACE(_xlfn.REGEXREPLACE(_xlpm._regex_pattern,\"\\G(?:[^\\\\\\[]|\\\\Q(?s:.*?)(?:\\\\E|$)|\\\\[^sQ]|(?>\\[(?:\\^?\\])?(?:\\\\.|\\[:\\^?[a-z]+:\\]|[^\\]\\\\])*\\]))*\\K\\\\s\",\"[\\x{9}-\\x{a}\\x{c}-\\x{d}\\x{20}]\"),\"\\G(?:[^\\\\]|\\\\Q(?s:.*?)(?:\\\\E|$)|\\\\[^sQ])*\\K\\\\s\",\"\\x{9}-\\x{a}\\x{c}-\\x{d}\\x{20}\")),_xlfn.LET(_xlpm._regex_pattern,IF(ISERROR(FIND(\"\\S\",_xlpm._regex_pattern)),_xlpm._regex_pattern,_xlfn.REGEXREPLACE(_xlfn.REGEXREPLACE(_xlpm._regex_pattern,\"\\G(?:[^\\\\\\[]|\\\\Q(?s:.*?)(?:\\\\E|$)|\\\\[^SQ]|(?>\\[(?:\\^?\\])?(?:\\\\.|\\[:\\^?[a-z]+:\\]|[^\\]\\\\])*\\]))*\\K\\\\S\",\"[\\x{0}-\\x{8}\\x{b}\\x{e}-\\x{1f}\\x{21}-\\x{10ffff}]\"),\"\\G(?:[^\\\\]|\\\\Q(?s:.*?)(?:\\\\E|$)|\\\\[^SQ])*\\K\\\\S\",\"\\x{0}-\\x{8}\\x{b}\\x{e}-\\x{1f}\\x{21}-\\x{10ffff}\")),_xlfn.LET(_xlpm._regex_pattern,IF(ISERROR(FIND(\"\\b\",_xlpm._regex_pattern))+ISERROR(FIND(\"\\B\",_xlpm._regex_pattern))=2,_xlpm._regex_pattern,_xlfn.REGEXREPLACE(_xlfn.REGEXREPLACE(_xlpm._regex_pattern,\"\\G(?:[^\\\\\\[]|\\\\Q(?s:.*?)(?:\\\\E|$)|\\\\[^bQ]|(?>\\[(?:\\^?\\])?(?:\\\\.|\\[:\\^?[a-z]+:\\]|[^\\]\\\\])*\\]))*\\K\\\\b\",\"(?-i:(?<![A-Za-z0-9_])(?=[A-Za-z0-9_])|(?<=[A-Za-z0-9_])(?![A-Za-z0-9_]))\"),\"\\G(?:[^\\\\\\[]|\\\\Q(?s:.*?)(?:\\\\E|$)|\\\\[^BQ]|(?>\\[(?:\\^?\\])?(?:\\\\.|\\[:\\^?[a-z]+:\\]|[^\\]\\\\])*\\]))*\\K\\\\B\",\"(?-i:(?<=[A-Za-z0-9_])(?=[A-Za-z0-9_])|(?<![A-Za-z0-9_])(?![A-Za-z0-9_]))\")),_xlfn.LET(_xlpm._regex_pattern,IF(ISERROR(FIND(\"\\v\",_xlpm._regex_pattern))+ISERROR(FIND(\"\\V\",_xlpm._regex_pattern))=2,_xlpm._regex_pattern,IF(_xlfn.REGEXTEST(_xlpm._regex_pattern,\"\\G(?:[^\\\\]|\\\\Q(?s:.*?)(?:\\\\E|$)|\\\\[^VQ])*\\K\\\\V\"),#VALUE!,_xlfn.REGEXREPLACE(_xlpm._regex_pattern,\"\\G(?:[^\\\\]|\\\\Q(?s:.*?)(?:\\\\E|$)|\\\\[^vQ])*\\K\\\\v\",\"\\x{B}\"))),_xlfn.REGEXREPLACE(IF(ISNUMBER(_xlpm._regex_text)+ISLOGICAL(_xlpm._regex_text),#VALUE!,_xlpm._regex_text),_xlpm._regex_pattern,_xlpm._regex_replacement))))))))))",
        "_xlfn.LAMBDA(_xlpm._regex_text,_xlpm._regex_pattern,_xlpm._regex_replacement,_xlfn.LET(_xlpm._regex_pattern,_xlfn.LET(_xlpm._regex_repeat_source,_xlfn.REGEXREPLACE(IF(_xlfn.REGEXTEST(_xlpm._regex_pattern,IF(_xlfn.REGEXTEST(_xlpm._regex_pattern,\"\\\\(?:[ceghijklmoquyEFGHIJKLMNORTUVXYZ1-9]|[^\\x00-\\x7F])\"),\"\\G(?:(?>\\\\Q(?s:.*?)(?:\\\\E|$))|\\\\[^Q]|[^\\\\])*?\\K\\\\(?:[A-Za-z](?<![aAfntvrbBdDsSwWCpPQxz])|[1-7](?![0-7])|[89]|[^\\x00-\\x7F])\",\"(?!)\"))+_xlfn.REGEXTEST(_xlpm._regex_pattern,IF(_xlfn.REGEXTEST(_xlpm._regex_pattern,\"\\(\\?(?!:|P<|<(?![=!])|[imsU]+(?:-[imsU]+)?[):]|-[imsU]+[):])|\\(\\*\")+_xlfn.REGEXTEST(_xlpm._regex_pattern,\"[*+?}](?:[*+?]|\\{)\")+_xlfn.REGEXTEST(_xlpm._regex_pattern,\"\\[(?s:.*)\\\\[AbBCQz]\"),\"\\G(?:(?>\\\\Q(?s:.*?)(?:\\\\E|$))|\\\\[^Q]|(?>\\[\\^?\\]?(?:(?>\\\\Q(?s:.*?)(?:\\\\E|$))|\\\\[^Q]|\\[:\\^?[a-z]+:\\]|(?!\\[:)[^\\]\\\\])*\\])|[^\\[\\\\])*?\\K(?:(?:\\(\\?(?!:|P<|<(?![=!])|[imsU]+(?:-[imsU]+)?[):]|-[imsU]+[):])|\\(\\*)|(?:[*+?]|\\{(?:0|[1-9][0-9]{0,8})(?:,(?:0|[1-9][0-9]{0,8})?)?\\})(?>\\??)(?:[*+?]|\\{(?:0|[1-9][0-9]{0,8})(?:,(?:0|[1-9][0-9]{0,8})?)?\\})|\\[\\^?\\]?(?:(?>\\\\Q(?s:.*?)(?:\\\\E|$))|\\\\[^Q]|\\[:\\^?[a-z]+:\\]|(?!\\[:)[^\\]\\\\])*?\\\\[AbBCQz])\",\"(?!)\")),#VALUE!,IF(ISERROR(FIND(\"\\w\",_xlpm._regex_pattern)),_xlpm._regex_pattern,_xlfn.REGEXREPLACE(_xlfn.REGEXREPLACE(_xlpm._regex_pattern,\"\\G(?:[^\\\\\\[]|(?>\\\\Q(?s:.*?)(?:\\\\E|$))|\\\\[^wQ]|(?>\\[\\^?\\]?(?:(?>\\\\Q(?s:.*?)(?:\\\\E|$))|\\\\[^Q]|\\[:\\^?[a-z]+:\\]|(?!\\[:)[^\\]\\\\])*\\]))*\\K\\\\w\",\"[0-9A-Za-z_]\"),\"\\G(?:[^\\\\]|(?>\\\\Q(?s:.*?)(?:\\\\E|$))|\\\\[^wQ])*\\K\\\\w\",\"0-9A-Za-z_\"))),IF(_xlfn.REGEXTEST(_xlpm._regex_pattern,\"\\\\[0-7]\"),\"\\G(?:[^\\\\]|(?>\\\\Q(?s:.*?)(?:\\\\E|$))|\\\\[^Q])*?\\K\\\\([0-7]{2,3}|0)\",\"(?!)\"),\"\\o{$1}\"),_xlpm._regex_repeat_checked,_xlfn.MAP(_xlpm._regex_repeat_source,_xlfn.LAMBDA(_xlpm._regex_repeat_pat,_xlfn.LET(_xlpm._regex_repeat_has,NOT(ISERROR(FIND(\"{\",_xlpm._regex_repeat_pat))),IF(_xlpm._regex_repeat_has,IF(ISERROR(_xlfn.REDUCE(\"1,1|\",_xlfn.REGEXEXTRACT(\" \"&IF(_xlpm._regex_repeat_has,_xlpm._regex_repeat_pat,\"\"),IF(_xlpm._regex_repeat_has,\"(?>\\\\Q(?s:.*?)(?:\\\\E|$))|(?>\\\\(?:[xo]\\{[0-9A-Fa-f]+\\}|[pP]\\{[^}]+\\}|[^Q]))|(?>\\[\\^?\\]?(?:\\\\.|\\[:\\^?[a-z]+:\\]|(?!\\[:)[^\\]\\\\])*\\])|\\(\\?(?:P?<[^>]*>|[imsU]*(?:-[imsU]+)?[:)])|[()]|\\{(?:0|[1-9][0-9]{0,8})(?:,(?:0|[1-9][0-9]{0,8})?)?\\}|(?s:.)\",\"(?s:.)\"),1),_xlfn.LAMBDA(_xlpm._regex_repeat_st,_xlpm._regex_repeat_tk,_xlfn.LET(_xlpm._regex_repeat_hi,--_xlfn.TEXTBEFORE(_xlpm._regex_repeat_st,\",\"),_xlpm._regex_repeat_last,--_xlfn.TEXTBEFORE(_xlfn.TEXTAFTER(_xlpm._regex_repeat_st,\",\"),\"|\"),_xlpm._regex_repeat_stack,_xlfn.TEXTAFTER(_xlpm._regex_repeat_st,\"|\"),_xlpm._regex_repeat_kind,LEFT(_xlpm._regex_repeat_tk,1),IF(_xlpm._regex_repeat_kind=\"(\",IF(RIGHT(_xlpm._regex_repeat_tk,1)=\")\",_xlpm._regex_repeat_st,\"1,1|\"&_xlpm._regex_repeat_st),IF(_xlpm._regex_repeat_tk=\")\",MAX(--_xlfn.TEXTBEFORE(_xlpm._regex_repeat_stack,\",\"),_xlpm._regex_repeat_hi)&\",\"&_xlpm._regex_repeat_hi&\"|\"&_xlfn.TEXTAFTER(_xlpm._regex_repeat_stack,\"|\"),IF(AND(_xlpm._regex_repeat_kind=\"{\",LEN(_xlpm._regex_repeat_tk)>1),_xlfn.LET(_xlpm._regex_repeat_cnt,MAX(--_xlfn.REGEXEXTRACT(_xlpm._regex_repeat_tk,\"[0-9]+\",1)),_xlpm._regex_repeat_weight,_xlpm._regex_repeat_last*MAX(1,_xlpm._regex_repeat_cnt),IF(_xlpm._regex_repeat_weight>1000,#VALUE!,MAX(_xlpm._regex_repeat_hi,_xlpm._regex_repeat_weight)&\",\"&_xlpm._regex_repeat_weight&\"|\"&_xlpm._regex_repeat_stack)),IF(OR(_xlpm._regex_repeat_tk=\"*\",_xlpm._regex_repeat_tk=\"+\",_xlpm._regex_repeat_tk=\"?\",_xlpm._regex_repeat_tk=\"\\Q\\E\"),_xlpm._regex_repeat_st,_xlpm._regex_repeat_hi&\",1|\"&_xlpm._regex_repeat_stack)))))))),#VALUE!,_xlfn.REGEXREPLACE(_xlpm._regex_repeat_pat,IF(_xlpm._regex_repeat_has,\"\\G(?:[^\\\\\\[]|(?>\\\\Q(?s:.*?)(?:\\\\E|$))|(?>\\\\(?:[xo]\\{[0-9A-Fa-f]+\\}|[pP]\\{[^}]+\\}|[^Q]))|(?>\\[\\^?\\]?(?:\\\\.|\\[:\\^?[a-z]+:\\]|(?!\\[:)[^\\]\\\\])*\\]))*?\\K\\{(?!(?:0|[1-9][0-9]{0,8})(?:,(?:0|[1-9][0-9]{0,8})?)?\\})\",\"(?!)\"),\"\\{\",0)),_xlpm._regex_repeat_pat)))),IF(TYPE(_xlpm._regex_repeat_source)=64,_xlpm._regex_repeat_checked,INDEX(_xlpm._regex_repeat_checked,1,1))),_xlfn.LET(_xlpm._regex_pattern,IF(ISERROR(FIND(\"\\W\",_xlpm._regex_pattern)),_xlpm._regex_pattern,_xlfn.REGEXREPLACE(_xlfn.REGEXREPLACE(_xlfn.REGEXREPLACE(_xlfn.REGEXREPLACE(_xlpm._regex_pattern,\"\\G(?:[^\\\\\\[]|(?>\\\\Q(?s:.*?)(?:\\\\E|$))|\\\\[^WQ]|(?>\\[\\^?\\]?(?:(?>\\\\Q(?s:.*?)(?:\\\\E|$))|\\\\[^Q]|\\[:\\^?[a-z]+:\\]|(?!\\[:)[^\\]\\\\])*\\]))*\\K\\\\W\",\"[^0-9A-Za-z_]\"),\"\\G(?:[^\\\\\\[]|(?>\\\\Q(?s:.*?)(?:\\\\E|$))|\\\\[^Q]|(?>\\[\\^?\\]?(?:(?>\\\\Q(?s:.*?)(?:\\\\E|$))|\\\\[^Q]|\\[:\\^?[a-z]+:\\]|(?!\\[:)[^\\]\\\\])*\\]))*?\\K(\\[(?!\\^)\\]?(?:(?>\\\\Q(?s:.*?)(?:\\\\E|$))|\\\\[^WQ]|\\[:\\^?[a-z]+:\\]|(?!\\[:)[^\\]\\\\])*\\\\W(?:(?>\\\\Q(?s:.*?)(?:\\\\E|$))|\\\\[^Q]|\\[:\\^?[a-z]+:\\]|(?!\\[:)[^\\]\\\\])*\\])\",\"(?:[^0-9A-Za-z_]|$1)\"),\"\\G(?:[^\\\\\\[]|(?>\\\\Q(?s:.*?)(?:\\\\E|$))|\\\\[^Q]|(?>\\[\\^?\\]?(?:(?>\\\\Q(?s:.*?)(?:\\\\E|$))|\\\\[^Q]|\\[:\\^?[a-z]+:\\]|(?!\\[:)[^\\]\\\\])*\\]))*?\\K(\\[\\^\\]?(?:(?>\\\\Q(?s:.*?)(?:\\\\E|$))|\\\\[^WQ]|\\[:\\^?[a-z]+:\\]|(?!\\[:)[^\\]\\\\])*\\\\W(?:(?>\\\\Q(?s:.*?)(?:\\\\E|$))|\\\\[^Q]|\\[:\\^?[a-z]+:\\]|(?!\\[:)[^\\]\\\\])*\\])\",\"(?:(?=[0-9A-Za-z_])$1)\"),\"\\G(?:[^\\\\]|(?>\\\\Q(?s:.*?)(?:\\\\E|$))|\\\\[^WQ])*\\K\\\\W\",\"\\P{Any}\")),_xlfn.LET(_xlpm._regex_pattern,IF(ISERROR(FIND(\"\\d\",_xlpm._regex_pattern)),_xlpm._regex_pattern,_xlfn.REGEXREPLACE(_xlfn.REGEXREPLACE(_xlpm._regex_pattern,\"\\G(?:[^\\\\\\[]|\\\\Q(?s:.*?)(?:\\\\E|$)|\\\\[^dQ]|(?>\\[(?:\\^?\\])?(?:\\\\.|\\[:\\^?[a-z]+:\\]|[^\\]\\\\])*\\]))*\\K\\\\d\",\"[0-9]\"),\"\\G(?:[^\\\\]|\\\\Q(?s:.*?)(?:\\\\E|$)|\\\\[^dQ])*\\K\\\\d\",\"0-9\")),_xlfn.LET(_xlpm._regex_pattern,IF(ISERROR(FIND(\"\\D\",_xlpm._regex_pattern)),_xlpm._regex_pattern,_xlfn.REGEXREPLACE(_xlfn.REGEXREPLACE(_xlpm._regex_pattern,\"\\G(?:[^\\\\\\[]|\\\\Q(?s:.*?)(?:\\\\E|$)|\\\\[^DQ]|(?>\\[(?:\\^?\\])?(?:\\\\.|\\[:\\^?[a-z]+:\\]|[^\\]\\\\])*\\]))*\\K\\\\D\",\"[\\x{0}-\\x{2f}\\x{3a}-\\x{10ffff}]\"),\"\\G(?:[^\\\\]|\\\\Q(?s:.*?)(?:\\\\E|$)|\\\\[^DQ])*\\K\\\\D\",\"\\x{0}-\\x{2f}\\x{3a}-\\x{10ffff}\")),_xlfn.LET(_xlpm._regex_pattern,IF(ISERROR(FIND(\"\\s\",_xlpm._regex_pattern)),_xlpm._regex_pattern,_xlfn.REGEXREPLACE(_xlfn.REGEXREPLACE(_xlpm._regex_pattern,\"\\G(?:[^\\\\\\[]|\\\\Q(?s:.*?)(?:\\\\E|$)|\\\\[^sQ]|(?>\\[(?:\\^?\\])?(?:\\\\.|\\[:\\^?[a-z]+:\\]|[^\\]\\\\])*\\]))*\\K\\\\s\",\"[\\x{9}-\\x{a}\\x{c}-\\x{d}\\x{20}]\"),\"\\G(?:[^\\\\]|\\\\Q(?s:.*?)(?:\\\\E|$)|\\\\[^sQ])*\\K\\\\s\",\"\\x{9}-\\x{a}\\x{c}-\\x{d}\\x{20}\")),_xlfn.LET(_xlpm._regex_pattern,IF(ISERROR(FIND(\"\\S\",_xlpm._regex_pattern)),_xlpm._regex_pattern,_xlfn.REGEXREPLACE(_xlfn.REGEXREPLACE(_xlpm._regex_pattern,\"\\G(?:[^\\\\\\[]|\\\\Q(?s:.*?)(?:\\\\E|$)|\\\\[^SQ]|(?>\\[(?:\\^?\\])?(?:\\\\.|\\[:\\^?[a-z]+:\\]|[^\\]\\\\])*\\]))*\\K\\\\S\",\"[\\x{0}-\\x{8}\\x{b}\\x{e}-\\x{1f}\\x{21}-\\x{10ffff}]\"),\"\\G(?:[^\\\\]|\\\\Q(?s:.*?)(?:\\\\E|$)|\\\\[^SQ])*\\K\\\\S\",\"\\x{0}-\\x{8}\\x{b}\\x{e}-\\x{1f}\\x{21}-\\x{10ffff}\")),_xlfn.LET(_xlpm._regex_pattern,IF(ISERROR(FIND(\"\\b\",_xlpm._regex_pattern))+ISERROR(FIND(\"\\B\",_xlpm._regex_pattern))=2,_xlpm._regex_pattern,_xlfn.REGEXREPLACE(_xlfn.REGEXREPLACE(_xlpm._regex_pattern,\"\\G(?:[^\\\\\\[]|\\\\Q(?s:.*?)(?:\\\\E|$)|\\\\[^bQ]|(?>\\[(?:\\^?\\])?(?:\\\\.|\\[:\\^?[a-z]+:\\]|[^\\]\\\\])*\\]))*\\K\\\\b\",\"(?-i:(?<![A-Za-z0-9_])(?=[A-Za-z0-9_])|(?<=[A-Za-z0-9_])(?![A-Za-z0-9_]))\"),\"\\G(?:[^\\\\\\[]|\\\\Q(?s:.*?)(?:\\\\E|$)|\\\\[^BQ]|(?>\\[(?:\\^?\\])?(?:\\\\.|\\[:\\^?[a-z]+:\\]|[^\\]\\\\])*\\]))*\\K\\\\B\",\"(?-i:(?<=[A-Za-z0-9_])(?=[A-Za-z0-9_])|(?<![A-Za-z0-9_])(?![A-Za-z0-9_]))\")),_xlfn.LET(_xlpm._regex_pattern,IF(ISERROR(FIND(\"\\v\",_xlpm._regex_pattern))+ISERROR(FIND(\"\\V\",_xlpm._regex_pattern))=2,_xlpm._regex_pattern,IF(_xlfn.REGEXTEST(_xlpm._regex_pattern,\"\\G(?:[^\\\\]|\\\\Q(?s:.*?)(?:\\\\E|$)|\\\\[^VQ])*\\K\\\\V\"),#VALUE!,_xlfn.REGEXREPLACE(_xlpm._regex_pattern,\"\\G(?:[^\\\\]|\\\\Q(?s:.*?)(?:\\\\E|$)|\\\\[^vQ])*\\K\\\\v\",\"\\x{B}\"))),_xlfn.REGEXREPLACE(IF(ISNUMBER(_xlpm._regex_text)+ISLOGICAL(_xlpm._regex_text),#VALUE!,_xlpm._regex_text),_xlpm._regex_pattern,_xlpm._regex_replacement))))))))))",
        "_xlfn.LAMBDA(_xlpm._a,_xlpm._b,_xlpm._c,_xlfn.LET(_xlpm._b,_xlfn.LET(_xlpm._d,_xlfn.REGEXREPLACE(IF(_xlfn.REGEXTEST(_xlpm._b,IF(_xlfn.REGEXTEST(_xlpm._b,\"\\\\(?:[ceghijklmoquyEFGHIJKLMNORTUVXYZ1-9]|[^\\x00-\\x7F])\"),\"\\G(?:(?>\\\\Q(?s:.*?)(?:\\\\E|$))|\\\\[^Q]|[^\\\\])*?\\K\\\\(?:[A-Za-z](?<![aAfntvrbBdDsSwWCpPQxz])|[1-7](?![0-7])|[89]|[^\\x00-\\x7F])\",\"(?!)\"))+_xlfn.REGEXTEST(_xlpm._b,IF(_xlfn.REGEXTEST(_xlpm._b,\"\\(\\?(?!:|P<|<(?![=!])|[imsU]+(?:-[imsU]+)?[):]|-[imsU]+[):])|\\(\\*\")+_xlfn.REGEXTEST(_xlpm._b,\"[*+?}](?:[*+?]|\\{)\")+_xlfn.REGEXTEST(_xlpm._b,\"\\[(?s:.*)\\\\[AbBCQz]\"),\"\\G(?:(?>\\\\Q(?s:.*?)(?:\\\\E|$))|\\\\[^Q]|(?>\\[\\^?\\]?(?:(?>\\\\Q(?s:.*?)(?:\\\\E|$))|\\\\[^Q]|\\[:\\^?[a-z]+:\\]|(?!\\[:)[^\\]\\\\])*\\])|[^\\[\\\\])*?\\K(?:(?:\\(\\?(?!:|P<|<(?![=!])|[imsU]+(?:-[imsU]+)?[):]|-[imsU]+[):])|\\(\\*)|(?:[*+?]|\\{(?:0|[1-9][0-9]{0,8})(?:,(?:0|[1-9][0-9]{0,8})?)?\\})(?>\\??)(?:[*+?]|\\{(?:0|[1-9][0-9]{0,8})(?:,(?:0|[1-9][0-9]{0,8})?)?\\})|\\[\\^?\\]?(?:(?>\\\\Q(?s:.*?)(?:\\\\E|$))|\\\\[^Q]|\\[:\\^?[a-z]+:\\]|(?!\\[:)[^\\]\\\\])*?\\\\[AbBCQz])\",\"(?!)\")),#VALUE!,IF(ISERROR(FIND(\"\\w\",_xlpm._b)),_xlpm._b,_xlfn.REGEXREPLACE(_xlfn.REGEXREPLACE(_xlpm._b,\"\\G(?:[^\\\\\\[]|(?>\\\\Q(?s:.*?)(?:\\\\E|$))|\\\\[^wQ]|(?>\\[\\^?\\]?(?:(?>\\\\Q(?s:.*?)(?:\\\\E|$))|\\\\[^Q]|\\[:\\^?[a-z]+:\\]|(?!\\[:)[^\\]\\\\])*\\]))*\\K\\\\w\",\"[0-9A-Za-z_]\"),\"\\G(?:[^\\\\]|(?>\\\\Q(?s:.*?)(?:\\\\E|$))|\\\\[^wQ])*\\K\\\\w\",\"0-9A-Za-z_\"))),IF(_xlfn.REGEXTEST(_xlpm._b,\"\\\\[0-7]\"),\"\\G(?:[^\\\\]|(?>\\\\Q(?s:.*?)(?:\\\\E|$))|\\\\[^Q])*?\\K\\\\([0-7]{2,3}|0)\",\"(?!)\"),\"\\o{$1}\"),_xlpm._e,_xlfn.MAP(_xlpm._d,_xlfn.LAMBDA(_xlpm._f,IF(OR(NOT(ISERROR(FIND(\"{\",_xlpm._f))),IF(ISERROR(FIND(\"(?\",_xlpm._f))+ISERROR(FIND(\"\\Q\",_xlpm._f))=2,FALSE,_xlfn.REGEXTEST(_xlpm._f,\"(?:\\(\\?[imsU-]+\\)|\\\\Q\\\\E)[*+?]\"))),IFERROR(_xlfn.LET(_xlpm._g,_xlfn.REDUCE(_xlfn.HSTACK(1,1,0,0,\"\",\"\",\"\"),_xlfn.REGEXEXTRACT(_xlpm._f,\"(?>\\\\Q(?s:.*?)(?:\\\\E|$))|(?>\\\\(?:x(?:\\{[0-9A-Fa-f]+\\}|[0-9A-Fa-f]{2})|o\\{[0-7]+\\}|[pP](?:\\{[^}]+\\}|[A-Za-z])|[^Q]))|(?>\\[\\^?\\]?(?:\\\\.|\\[:\\^?[a-z]+:\\]|(?!\\[:)[^\\]\\\\])*\\])|\\(\\?(?:P?<[^>]*>|[imsU]*(?:-[imsU]+)?[:)])|(?:[*+?]|\\{(?:0|[1-9][0-9]{0,8})(?:,(?:0|[1-9][0-9]{0,8})?)?\\})\\??|(?s:.)\",1),_xlfn.LAMBDA(_xlpm._h,_xlpm._i,_xlfn.LET(_xlpm._j,INDEX(_xlpm._h,1,1),_xlpm._k,INDEX(_xlpm._h,1,2),_xlpm._l,INDEX(_xlpm._h,1,3),_xlpm._m,INDEX(_xlpm._h,1,4),_xlpm._n,INDEX(_xlpm._h,1,5),_xlpm._o,INDEX(_xlpm._h,1,6),_xlpm._p,INDEX(_xlpm._h,1,7),_xlpm._q,LEFT(_xlpm._i,1),IF(_xlpm._q=\"(\",_xlfn.LET(_xlpm._r,_xlfn.REGEXTEST(_xlpm._i,\"^\\(\\?[imsU]*(?:-[imsU]+)?[:)]$\"),_xlpm._s,IF(_xlpm._r,SUBSTITUTE(SUBSTITUTE(SUBSTITUTE(SUBSTITUTE(_xlpm._i,\"U\",\"\"),\"-)\",\")\"),\"-:\",\":\"),\"(?)\",\"\"),_xlpm._i),_xlpm._t,IF(_xlpm._r,IF(ISNUMBER(FIND(\"U\",_xlfn.TEXTAFTER(_xlpm._i&\"-\",\"-\"))),0,IF(ISNUMBER(FIND(\"U\",_xlfn.TEXTBEFORE(_xlpm._i&\"-\",\"-\"))),1,_xlpm._m)),_xlpm._m),IF(RIGHT(_xlpm._i,1)=\")\",_xlfn.HSTACK(_xlpm._j,_xlpm._k,_xlpm._l,_xlpm._t,_xlpm._n,_xlpm._o,_xlpm._p&_xlpm._s),_xlfn.HSTACK(1,1,0,_xlpm._t,_xlpm._j&\",\"&(LEN(_xlpm._o&_xlpm._p)+1)&\",\"&_xlpm._m&\"|\"&_xlpm._n,_xlpm._o&_xlpm._p&_xlpm._s,\"\"))),IF(_xlpm._i=\")\",_xlfn.LET(_xlpm._u,_xlfn.TEXTBEFORE(_xlpm._n,\"|\"),_xlpm._v,--_xlfn.TEXTBEFORE(_xlpm._u,\",\"),_xlpm._w,--_xlfn.TEXTBEFORE(_xlfn.TEXTAFTER(_xlpm._u,\",\"),\",\"),_xlpm._x,--_xlfn.TEXTAFTER(_xlpm._u,\",\",2),_xlfn.HSTACK(MAX(_xlpm._j,_xlpm._v),_xlpm._j,_xlpm._w,_xlpm._x,_xlfn.TEXTAFTER(_xlpm._n,\"|\"),_xlpm._o&_xlpm._p&_xlpm._i,\"\")),IF(_xlfn.REGEXTEST(_xlpm._i,\"^(?:[*+?]|\\{(?:0|[1-9][0-9]{0,8})(?:,(?:0|[1-9][0-9]{0,8})?)?\\})\\??$\"),_xlfn.LET(_xlpm._y,AND(LEN(_xlpm._i)>1,RIGHT(_xlpm._i,1)=\"?\"),_xlpm._z,LEFT(_xlpm._i,LEN(_xlpm._i)-_xlpm._y),_xlpm._aa,_xlpm._k*IF(_xlpm._q=\"{\",MAX(1,--_xlfn.REGEXEXTRACT(_xlpm._z,\"[0-9]+\",1)),1),IF(OR(_xlpm._l=0,_xlpm._aa>1000),#VALUE!,_xlfn.HSTACK(MAX(_xlpm._j,_xlpm._aa),_xlpm._aa,_xlpm._l,_xlpm._m,_xlpm._n,LEFT(_xlpm._o,_xlpm._l-1)&\"(?:\"&MID(_xlpm._o,_xlpm._l,LEN(_xlpm._o))&\")\"&_xlpm._z&IF(--_xlpm._y<>_xlpm._m,\"?\",\"\"),_xlpm._p))),IF(LEFT(_xlpm._i,2)=\"\\Q\",_xlfn.LET(_xlpm._ab,MID(_xlpm._i,3,LEN(_xlpm._i)-IF(RIGHT(_xlpm._i,2)=\"\\E\",4,2)),IF(_xlpm._ab=\"\",_xlpm._h,_xlfn.LET(_xlpm._ac,_xlfn.REGEXEXTRACT(_xlpm._ab,\"(?s:.)$\",0),_xlpm._ad,_xlpm._o&_xlpm._p&\"\\Q\"&LEFT(_xlpm._ab,LEN(_xlpm._ab)-LEN(_xlpm._ac))&\"\\E\",_xlfn.HSTACK(_xlpm._j,1,LEN(_xlpm._ad)+1,_xlpm._m,_xlpm._n,_xlpm._ad&\"\\Q\"&_xlpm._ac&\"\\E\",\"\")))),_xlfn.HSTACK(_xlpm._j,1,IF(_xlpm._i=\"|\",0,LEN(_xlpm._o&_xlpm._p)+1),_xlpm._m,_xlpm._n,_xlpm._o&_xlpm._p&IF(_xlpm._i=\"{\",\"\\{\",_xlpm._i),\"\")))))))),INDEX(_xlpm._g,1,6)&INDEX(_xlpm._g,1,7)),#VALUE!),_xlpm._f))),IF(TYPE(_xlpm._d)=64,_xlpm._e,INDEX(_xlpm._e,1,1))),_xlfn.LET(_xlpm._b,IF(ISERROR(FIND(\"\\W\",_xlpm._b)),_xlpm._b,_xlfn.REGEXREPLACE(_xlfn.REGEXREPLACE(_xlfn.REGEXREPLACE(_xlfn.REGEXREPLACE(_xlpm._b,\"\\G(?:[^\\\\\\[]|(?>\\\\Q(?s:.*?)(?:\\\\E|$))|\\\\[^WQ]|(?>\\[\\^?\\]?(?:(?>\\\\Q(?s:.*?)(?:\\\\E|$))|\\\\[^Q]|\\[:\\^?[a-z]+:\\]|(?!\\[:)[^\\]\\\\])*\\]))*\\K\\\\W\",\"[^0-9A-Za-z_]\"),\"\\G(?:[^\\\\\\[]|(?>\\\\Q(?s:.*?)(?:\\\\E|$))|\\\\[^Q]|(?>\\[\\^?\\]?(?:(?>\\\\Q(?s:.*?)(?:\\\\E|$))|\\\\[^Q]|\\[:\\^?[a-z]+:\\]|(?!\\[:)[^\\]\\\\])*\\]))*?\\K(\\[(?!\\^)\\]?(?:(?>\\\\Q(?s:.*?)(?:\\\\E|$))|\\\\[^WQ]|\\[:\\^?[a-z]+:\\]|(?!\\[:)[^\\]\\\\])*\\\\W(?:(?>\\\\Q(?s:.*?)(?:\\\\E|$))|\\\\[^Q]|\\[:\\^?[a-z]+:\\]|(?!\\[:)[^\\]\\\\])*\\])\",\"(?:[^0-9A-Za-z_]|$1)\"),\"\\G(?:[^\\\\\\[]|(?>\\\\Q(?s:.*?)(?:\\\\E|$))|\\\\[^Q]|(?>\\[\\^?\\]?(?:(?>\\\\Q(?s:.*?)(?:\\\\E|$))|\\\\[^Q]|\\[:\\^?[a-z]+:\\]|(?!\\[:)[^\\]\\\\])*\\]))*?\\K(\\[\\^\\]?(?:(?>\\\\Q(?s:.*?)(?:\\\\E|$))|\\\\[^WQ]|\\[:\\^?[a-z]+:\\]|(?!\\[:)[^\\]\\\\])*\\\\W(?:(?>\\\\Q(?s:.*?)(?:\\\\E|$))|\\\\[^Q]|\\[:\\^?[a-z]+:\\]|(?!\\[:)[^\\]\\\\])*\\])\",\"(?:(?=[0-9A-Za-z_])$1)\"),\"\\G(?:[^\\\\]|(?>\\\\Q(?s:.*?)(?:\\\\E|$))|\\\\[^WQ])*\\K\\\\W\",\"\\P{Any}\")),_xlfn.LET(_xlpm._b,IF(ISERROR(FIND(\"\\d\",_xlpm._b)),_xlpm._b,_xlfn.REGEXREPLACE(_xlfn.REGEXREPLACE(_xlpm._b,\"\\G(?:[^\\\\\\[]|\\\\Q(?s:.*?)(?:\\\\E|$)|\\\\[^dQ]|(?>\\[(?:\\^?\\])?(?:\\\\.|\\[:\\^?[a-z]+:\\]|[^\\]\\\\])*\\]))*\\K\\\\d\",\"[0-9]\"),\"\\G(?:[^\\\\]|\\\\Q(?s:.*?)(?:\\\\E|$)|\\\\[^dQ])*\\K\\\\d\",\"0-9\")),_xlfn.LET(_xlpm._b,IF(ISERROR(FIND(\"\\D\",_xlpm._b)),_xlpm._b,_xlfn.REGEXREPLACE(_xlfn.REGEXREPLACE(_xlpm._b,\"\\G(?:[^\\\\\\[]|\\\\Q(?s:.*?)(?:\\\\E|$)|\\\\[^DQ]|(?>\\[(?:\\^?\\])?(?:\\\\.|\\[:\\^?[a-z]+:\\]|[^\\]\\\\])*\\]))*\\K\\\\D\",\"[\\x{0}-\\x{2f}\\x{3a}-\\x{10ffff}]\"),\"\\G(?:[^\\\\]|\\\\Q(?s:.*?)(?:\\\\E|$)|\\\\[^DQ])*\\K\\\\D\",\"\\x{0}-\\x{2f}\\x{3a}-\\x{10ffff}\")),_xlfn.LET(_xlpm._b,IF(ISERROR(FIND(\"\\s\",_xlpm._b)),_xlpm._b,_xlfn.REGEXREPLACE(_xlfn.REGEXREPLACE(_xlpm._b,\"\\G(?:[^\\\\\\[]|\\\\Q(?s:.*?)(?:\\\\E|$)|\\\\[^sQ]|(?>\\[(?:\\^?\\])?(?:\\\\.|\\[:\\^?[a-z]+:\\]|[^\\]\\\\])*\\]))*\\K\\\\s\",\"[\\x{9}-\\x{a}\\x{c}-\\x{d}\\x{20}]\"),\"\\G(?:[^\\\\]|\\\\Q(?s:.*?)(?:\\\\E|$)|\\\\[^sQ])*\\K\\\\s\",\"\\x{9}-\\x{a}\\x{c}-\\x{d}\\x{20}\")),_xlfn.LET(_xlpm._b,IF(ISERROR(FIND(\"\\S\",_xlpm._b)),_xlpm._b,_xlfn.REGEXREPLACE(_xlfn.REGEXREPLACE(_xlpm._b,\"\\G(?:[^\\\\\\[]|\\\\Q(?s:.*?)(?:\\\\E|$)|\\\\[^SQ]|(?>\\[(?:\\^?\\])?(?:\\\\.|\\[:\\^?[a-z]+:\\]|[^\\]\\\\])*\\]))*\\K\\\\S\",\"[\\x{0}-\\x{8}\\x{b}\\x{e}-\\x{1f}\\x{21}-\\x{10ffff}]\"),\"\\G(?:[^\\\\]|\\\\Q(?s:.*?)(?:\\\\E|$)|\\\\[^SQ])*\\K\\\\S\",\"\\x{0}-\\x{8}\\x{b}\\x{e}-\\x{1f}\\x{21}-\\x{10ffff}\")),_xlfn.LET(_xlpm._b,IF(ISERROR(FIND(\"\\b\",_xlpm._b))+ISERROR(FIND(\"\\B\",_xlpm._b))=2,_xlpm._b,_xlfn.REGEXREPLACE(_xlfn.REGEXREPLACE(_xlpm._b,\"\\G(?:[^\\\\\\[]|\\\\Q(?s:.*?)(?:\\\\E|$)|\\\\[^bQ]|(?>\\[(?:\\^?\\])?(?:\\\\.|\\[:\\^?[a-z]+:\\]|[^\\]\\\\])*\\]))*\\K\\\\b\",\"(?-i:(?<![A-Za-z0-9_])(?=[A-Za-z0-9_])|(?<=[A-Za-z0-9_])(?![A-Za-z0-9_]))\"),\"\\G(?:[^\\\\\\[]|\\\\Q(?s:.*?)(?:\\\\E|$)|\\\\[^BQ]|(?>\\[(?:\\^?\\])?(?:\\\\.|\\[:\\^?[a-z]+:\\]|[^\\]\\\\])*\\]))*\\K\\\\B\",\"(?-i:(?<=[A-Za-z0-9_])(?=[A-Za-z0-9_])|(?<![A-Za-z0-9_])(?![A-Za-z0-9_]))\")),_xlfn.LET(_xlpm._b,IF(ISERROR(FIND(\"\\v\",_xlpm._b))+ISERROR(FIND(\"\\V\",_xlpm._b))=2,_xlpm._b,IF(_xlfn.REGEXTEST(_xlpm._b,\"\\G(?:[^\\\\]|\\\\Q(?s:.*?)(?:\\\\E|$)|\\\\[^VQ])*\\K\\\\V\"),#VALUE!,_xlfn.REGEXREPLACE(_xlpm._b,\"\\G(?:[^\\\\]|\\\\Q(?s:.*?)(?:\\\\E|$)|\\\\[^vQ])*\\K\\\\v\",\"\\x{B}\"))),_xlfn.REGEXREPLACE(IF(ISNUMBER(_xlpm._a)+ISLOGICAL(_xlpm._a),#VALUE!,_xlpm._a),_xlpm._b,_xlpm._c))))))))))",
    ],
    [
        "_xlfn.LAMBDA(_xlpm._regex_text,_xlpm._regex_pattern,_xlfn.LET(_xlpm._regex_value,IF(ISNUMBER(_xlpm._regex_text)+ISLOGICAL(_xlpm._regex_text),#VALUE!,_xlpm._regex_text),_xlfn.IFNA(_xlfn.REGEXEXTRACT(_xlpm._regex_value,_xlpm._regex_pattern,2),_xlfn.REGEXEXTRACT(_xlpm._regex_value,_xlpm._regex_pattern,0))))",
        "_xlfn.LAMBDA(_xlpm._regex_text,_xlpm._regex_pattern,_xlfn.LET(_xlpm._regex_pattern,IF(ISERROR(FIND(\"\\v\",_xlpm._regex_pattern))+ISERROR(FIND(\"\\V\",_xlpm._regex_pattern))=2,_xlpm._regex_pattern,IF(_xlfn.REGEXTEST(_xlpm._regex_pattern,\"\\G(?:[^\\\\]|\\\\Q(?s:.*?)(?:\\\\E|$)|\\\\[^VQ])*\\K\\\\V\"),#VALUE!,_xlfn.REGEXREPLACE(_xlpm._regex_pattern,\"\\G(?:[^\\\\]|\\\\Q(?s:.*?)(?:\\\\E|$)|\\\\[^vQ])*\\K\\\\v\",\"\\x{B}\"))),_xlfn.LET(_xlpm._regex_value,IF(ISNUMBER(_xlpm._regex_text)+ISLOGICAL(_xlpm._regex_text),#VALUE!,_xlpm._regex_text),_xlfn.IFNA(_xlfn.REGEXEXTRACT(_xlpm._regex_value,_xlpm._regex_pattern,2),_xlfn.REGEXEXTRACT(_xlpm._regex_value,_xlpm._regex_pattern,0)))))",
        "_xlfn.LAMBDA(_xlpm._regex_text,_xlpm._regex_pattern,_xlfn.LET(_xlpm._regex_pattern,IF(ISERROR(FIND(\"\\b\",_xlpm._regex_pattern))+ISERROR(FIND(\"\\B\",_xlpm._regex_pattern))=2,_xlpm._regex_pattern,_xlfn.REGEXREPLACE(_xlfn.REGEXREPLACE(_xlpm._regex_pattern,\"\\G(?:[^\\\\\\[]|\\\\Q(?s:.*?)(?:\\\\E|$)|\\\\[^bQ]|(?>\\[(?:\\^?\\])?(?:\\\\.|\\[:[a-z]+:\\]|[^\\]\\\\])*\\]))*\\K\\\\b\",\"(?-i:(?<![A-Za-z0-9_])(?=[A-Za-z0-9_])|(?<=[A-Za-z0-9_])(?![A-Za-z0-9_]))\"),\"\\G(?:[^\\\\\\[]|\\\\Q(?s:.*?)(?:\\\\E|$)|\\\\[^BQ]|(?>\\[(?:\\^?\\])?(?:\\\\.|\\[:[a-z]+:\\]|[^\\]\\\\])*\\]))*\\K\\\\B\",\"(?-i:(?<=[A-Za-z0-9_])(?=[A-Za-z0-9_])|(?<![A-Za-z0-9_])(?![A-Za-z0-9_]))\")),_xlfn.LET(_xlpm._regex_pattern,IF(ISERROR(FIND(\"\\v\",_xlpm._regex_pattern))+ISERROR(FIND(\"\\V\",_xlpm._regex_pattern))=2,_xlpm._regex_pattern,IF(_xlfn.REGEXTEST(_xlpm._regex_pattern,\"\\G(?:[^\\\\]|\\\\Q(?s:.*?)(?:\\\\E|$)|\\\\[^VQ])*\\K\\\\V\"),#VALUE!,_xlfn.REGEXREPLACE(_xlpm._regex_pattern,\"\\G(?:[^\\\\]|\\\\Q(?s:.*?)(?:\\\\E|$)|\\\\[^vQ])*\\K\\\\v\",\"\\x{B}\"))),_xlfn.LET(_xlpm._regex_value,IF(ISNUMBER(_xlpm._regex_text)+ISLOGICAL(_xlpm._regex_text),#VALUE!,_xlpm._regex_text),_xlfn.IFNA(_xlfn.REGEXEXTRACT(_xlpm._regex_value,_xlpm._regex_pattern,2),_xlfn.REGEXEXTRACT(_xlpm._regex_value,_xlpm._regex_pattern,0))))))",
        "_xlfn.LAMBDA(_xlpm._regex_text,_xlpm._regex_pattern,_xlfn.LET(_xlpm._regex_pattern,IF(ISERROR(FIND(\"\\d\",_xlpm._regex_pattern)),_xlpm._regex_pattern,_xlfn.REGEXREPLACE(_xlfn.REGEXREPLACE(_xlpm._regex_pattern,\"\\G(?:[^\\\\\\[]|\\\\Q(?s:.*?)(?:\\\\E|$)|\\\\[^dQ]|(?>\\[(?:\\^?\\])?(?:\\\\.|\\[:[a-z]+:\\]|[^\\]\\\\])*\\]))*\\K\\\\d\",\"[0-9]\"),\"\\G(?:[^\\\\]|\\\\Q(?s:.*?)(?:\\\\E|$)|\\\\[^dQ])*\\K\\\\d\",\"0-9\")),_xlfn.LET(_xlpm._regex_pattern,IF(ISERROR(FIND(\"\\D\",_xlpm._regex_pattern)),_xlpm._regex_pattern,_xlfn.REGEXREPLACE(_xlfn.REGEXREPLACE(_xlpm._regex_pattern,\"\\G(?:[^\\\\\\[]|\\\\Q(?s:.*?)(?:\\\\E|$)|\\\\[^DQ]|(?>\\[(?:\\^?\\])?(?:\\\\.|\\[:[a-z]+:\\]|[^\\]\\\\])*\\]))*\\K\\\\D\",\"[\\x{0}-\\x{2f}\\x{3a}-\\x{10ffff}]\"),\"\\G(?:[^\\\\]|\\\\Q(?s:.*?)(?:\\\\E|$)|\\\\[^DQ])*\\K\\\\D\",\"\\x{0}-\\x{2f}\\x{3a}-\\x{10ffff}\")),_xlfn.LET(_xlpm._regex_pattern,IF(ISERROR(FIND(\"\\s\",_xlpm._regex_pattern)),_xlpm._regex_pattern,_xlfn.REGEXREPLACE(_xlfn.REGEXREPLACE(_xlpm._regex_pattern,\"\\G(?:[^\\\\\\[]|\\\\Q(?s:.*?)(?:\\\\E|$)|\\\\[^sQ]|(?>\\[(?:\\^?\\])?(?:\\\\.|\\[:[a-z]+:\\]|[^\\]\\\\])*\\]))*\\K\\\\s\",\"[\\x{9}-\\x{a}\\x{c}-\\x{d}\\x{20}]\"),\"\\G(?:[^\\\\]|\\\\Q(?s:.*?)(?:\\\\E|$)|\\\\[^sQ])*\\K\\\\s\",\"\\x{9}-\\x{a}\\x{c}-\\x{d}\\x{20}\")),_xlfn.LET(_xlpm._regex_pattern,IF(ISERROR(FIND(\"\\S\",_xlpm._regex_pattern)),_xlpm._regex_pattern,_xlfn.REGEXREPLACE(_xlfn.REGEXREPLACE(_xlpm._regex_pattern,\"\\G(?:[^\\\\\\[]|\\\\Q(?s:.*?)(?:\\\\E|$)|\\\\[^SQ]|(?>\\[(?:\\^?\\])?(?:\\\\.|\\[:[a-z]+:\\]|[^\\]\\\\])*\\]))*\\K\\\\S\",\"[\\x{0}-\\x{8}\\x{b}\\x{e}-\\x{1f}\\x{21}-\\x{10ffff}]\"),\"\\G(?:[^\\\\]|\\\\Q(?s:.*?)(?:\\\\E|$)|\\\\[^SQ])*\\K\\\\S\",\"\\x{0}-\\x{8}\\x{b}\\x{e}-\\x{1f}\\x{21}-\\x{10ffff}\")),_xlfn.LET(_xlpm._regex_pattern,IF(ISERROR(FIND(\"\\b\",_xlpm._regex_pattern))+ISERROR(FIND(\"\\B\",_xlpm._regex_pattern))=2,_xlpm._regex_pattern,_xlfn.REGEXREPLACE(_xlfn.REGEXREPLACE(_xlpm._regex_pattern,\"\\G(?:[^\\\\\\[]|\\\\Q(?s:.*?)(?:\\\\E|$)|\\\\[^bQ]|(?>\\[(?:\\^?\\])?(?:\\\\.|\\[:[a-z]+:\\]|[^\\]\\\\])*\\]))*\\K\\\\b\",\"(?-i:(?<![A-Za-z0-9_])(?=[A-Za-z0-9_])|(?<=[A-Za-z0-9_])(?![A-Za-z0-9_]))\"),\"\\G(?:[^\\\\\\[]|\\\\Q(?s:.*?)(?:\\\\E|$)|\\\\[^BQ]|(?>\\[(?:\\^?\\])?(?:\\\\.|\\[:[a-z]+:\\]|[^\\]\\\\])*\\]))*\\K\\\\B\",\"(?-i:(?<=[A-Za-z0-9_])(?=[A-Za-z0-9_])|(?<![A-Za-z0-9_])(?![A-Za-z0-9_]))\")),_xlfn.LET(_xlpm._regex_pattern,IF(ISERROR(FIND(\"\\v\",_xlpm._regex_pattern))+ISERROR(FIND(\"\\V\",_xlpm._regex_pattern))=2,_xlpm._regex_pattern,IF(_xlfn.REGEXTEST(_xlpm._regex_pattern,\"\\G(?:[^\\\\]|\\\\Q(?s:.*?)(?:\\\\E|$)|\\\\[^VQ])*\\K\\\\V\"),#VALUE!,_xlfn.REGEXREPLACE(_xlpm._regex_pattern,\"\\G(?:[^\\\\]|\\\\Q(?s:.*?)(?:\\\\E|$)|\\\\[^vQ])*\\K\\\\v\",\"\\x{B}\"))),_xlfn.LET(_xlpm._regex_value,IF(ISNUMBER(_xlpm._regex_text)+ISLOGICAL(_xlpm._regex_text),#VALUE!,_xlpm._regex_text),_xlfn.IFNA(_xlfn.REGEXEXTRACT(_xlpm._regex_value,_xlpm._regex_pattern,2),_xlfn.REGEXEXTRACT(_xlpm._regex_value,_xlpm._regex_pattern,0))))))))))",
        "_xlfn.LAMBDA(_xlpm._regex_text,_xlpm._regex_pattern,_xlfn.LET(_xlpm._regex_pattern,IF(ISERROR(FIND(\"\\d\",_xlpm._regex_pattern)),_xlpm._regex_pattern,_xlfn.REGEXREPLACE(_xlfn.REGEXREPLACE(_xlpm._regex_pattern,\"\\G(?:[^\\\\\\[]|\\\\Q(?s:.*?)(?:\\\\E|$)|\\\\[^dQ]|(?>\\[(?:\\^?\\])?(?:\\\\.|\\[:\\^?[a-z]+:\\]|[^\\]\\\\])*\\]))*\\K\\\\d\",\"[0-9]\"),\"\\G(?:[^\\\\]|\\\\Q(?s:.*?)(?:\\\\E|$)|\\\\[^dQ])*\\K\\\\d\",\"0-9\")),_xlfn.LET(_xlpm._regex_pattern,IF(ISERROR(FIND(\"\\D\",_xlpm._regex_pattern)),_xlpm._regex_pattern,_xlfn.REGEXREPLACE(_xlfn.REGEXREPLACE(_xlpm._regex_pattern,\"\\G(?:[^\\\\\\[]|\\\\Q(?s:.*?)(?:\\\\E|$)|\\\\[^DQ]|(?>\\[(?:\\^?\\])?(?:\\\\.|\\[:\\^?[a-z]+:\\]|[^\\]\\\\])*\\]))*\\K\\\\D\",\"[\\x{0}-\\x{2f}\\x{3a}-\\x{10ffff}]\"),\"\\G(?:[^\\\\]|\\\\Q(?s:.*?)(?:\\\\E|$)|\\\\[^DQ])*\\K\\\\D\",\"\\x{0}-\\x{2f}\\x{3a}-\\x{10ffff}\")),_xlfn.LET(_xlpm._regex_pattern,IF(ISERROR(FIND(\"\\s\",_xlpm._regex_pattern)),_xlpm._regex_pattern,_xlfn.REGEXREPLACE(_xlfn.REGEXREPLACE(_xlpm._regex_pattern,\"\\G(?:[^\\\\\\[]|\\\\Q(?s:.*?)(?:\\\\E|$)|\\\\[^sQ]|(?>\\[(?:\\^?\\])?(?:\\\\.|\\[:\\^?[a-z]+:\\]|[^\\]\\\\])*\\]))*\\K\\\\s\",\"[\\x{9}-\\x{a}\\x{c}-\\x{d}\\x{20}]\"),\"\\G(?:[^\\\\]|\\\\Q(?s:.*?)(?:\\\\E|$)|\\\\[^sQ])*\\K\\\\s\",\"\\x{9}-\\x{a}\\x{c}-\\x{d}\\x{20}\")),_xlfn.LET(_xlpm._regex_pattern,IF(ISERROR(FIND(\"\\S\",_xlpm._regex_pattern)),_xlpm._regex_pattern,_xlfn.REGEXREPLACE(_xlfn.REGEXREPLACE(_xlpm._regex_pattern,\"\\G(?:[^\\\\\\[]|\\\\Q(?s:.*?)(?:\\\\E|$)|\\\\[^SQ]|(?>\\[(?:\\^?\\])?(?:\\\\.|\\[:\\^?[a-z]+:\\]|[^\\]\\\\])*\\]))*\\K\\\\S\",\"[\\x{0}-\\x{8}\\x{b}\\x{e}-\\x{1f}\\x{21}-\\x{10ffff}]\"),\"\\G(?:[^\\\\]|\\\\Q(?s:.*?)(?:\\\\E|$)|\\\\[^SQ])*\\K\\\\S\",\"\\x{0}-\\x{8}\\x{b}\\x{e}-\\x{1f}\\x{21}-\\x{10ffff}\")),_xlfn.LET(_xlpm._regex_pattern,IF(ISERROR(FIND(\"\\b\",_xlpm._regex_pattern))+ISERROR(FIND(\"\\B\",_xlpm._regex_pattern))=2,_xlpm._regex_pattern,_xlfn.REGEXREPLACE(_xlfn.REGEXREPLACE(_xlpm._regex_pattern,\"\\G(?:[^\\\\\\[]|\\\\Q(?s:.*?)(?:\\\\E|$)|\\\\[^bQ]|(?>\\[(?:\\^?\\])?(?:\\\\.|\\[:\\^?[a-z]+:\\]|[^\\]\\\\])*\\]))*\\K\\\\b\",\"(?-i:(?<![A-Za-z0-9_])(?=[A-Za-z0-9_])|(?<=[A-Za-z0-9_])(?![A-Za-z0-9_]))\"),\"\\G(?:[^\\\\\\[]|\\\\Q(?s:.*?)(?:\\\\E|$)|\\\\[^BQ]|(?>\\[(?:\\^?\\])?(?:\\\\.|\\[:\\^?[a-z]+:\\]|[^\\]\\\\])*\\]))*\\K\\\\B\",\"(?-i:(?<=[A-Za-z0-9_])(?=[A-Za-z0-9_])|(?<![A-Za-z0-9_])(?![A-Za-z0-9_]))\")),_xlfn.LET(_xlpm._regex_pattern,IF(ISERROR(FIND(\"\\v\",_xlpm._regex_pattern))+ISERROR(FIND(\"\\V\",_xlpm._regex_pattern))=2,_xlpm._regex_pattern,IF(_xlfn.REGEXTEST(_xlpm._regex_pattern,\"\\G(?:[^\\\\]|\\\\Q(?s:.*?)(?:\\\\E|$)|\\\\[^VQ])*\\K\\\\V\"),#VALUE!,_xlfn.REGEXREPLACE(_xlpm._regex_pattern,\"\\G(?:[^\\\\]|\\\\Q(?s:.*?)(?:\\\\E|$)|\\\\[^vQ])*\\K\\\\v\",\"\\x{B}\"))),_xlfn.LET(_xlpm._regex_value,IF(ISNUMBER(_xlpm._regex_text)+ISLOGICAL(_xlpm._regex_text),#VALUE!,_xlpm._regex_text),_xlfn.IFNA(_xlfn.REGEXEXTRACT(_xlpm._regex_value,_xlpm._regex_pattern,2),_xlfn.REGEXEXTRACT(_xlpm._regex_value,_xlpm._regex_pattern,0))))))))))",
        "_xlfn.LAMBDA(_xlpm._regex_text,_xlpm._regex_pattern,_xlfn.LET(_xlpm._regex_pattern,IF(ISERROR(FIND(\"\\w\",_xlpm._regex_pattern)),_xlpm._regex_pattern,_xlfn.REGEXREPLACE(_xlfn.REGEXREPLACE(_xlpm._regex_pattern,\"\\G(?:[^\\\\\\[]|(?>\\\\Q(?s:.*?)(?:\\\\E|$))|\\\\[^wQ]|(?>\\[\\^?\\]?(?:(?>\\\\Q(?s:.*?)(?:\\\\E|$))|\\\\[^Q]|\\[:\\^?[a-z]+:\\]|(?!\\[:)[^\\]\\\\])*\\]))*\\K\\\\w\",\"[0-9A-Za-z_]\"),\"\\G(?:[^\\\\]|(?>\\\\Q(?s:.*?)(?:\\\\E|$))|\\\\[^wQ])*\\K\\\\w\",\"0-9A-Za-z_\")),_xlfn.LET(_xlpm._regex_pattern,IF(ISERROR(FIND(\"\\W\",_xlpm._regex_pattern)),_xlpm._regex_pattern,_xlfn.REGEXREPLACE(_xlfn.REGEXREPLACE(_xlfn.REGEXREPLACE(_xlfn.REGEXREPLACE(_xlpm._regex_pattern,\"\\G(?:[^\\\\\\[]|(?>\\\\Q(?s:.*?)(?:\\\\E|$))|\\\\[^WQ]|(?>\\[\\^?\\]?(?:(?>\\\\Q(?s:.*?)(?:\\\\E|$))|\\\\[^Q]|\\[:\\^?[a-z]+:\\]|(?!\\[:)[^\\]\\\\])*\\]))*\\K\\\\W\",\"[^0-9A-Za-z_]\"),\"\\G(?:[^\\\\\\[]|(?>\\\\Q(?s:.*?)(?:\\\\E|$))|\\\\[^Q]|(?>\\[\\^?\\]?(?:(?>\\\\Q(?s:.*?)(?:\\\\E|$))|\\\\[^Q]|\\[:\\^?[a-z]+:\\]|(?!\\[:)[^\\]\\\\])*\\]))*?\\K(\\[(?!\\^)\\]?(?:(?>\\\\Q(?s:.*?)(?:\\\\E|$))|\\\\[^WQ]|\\[:\\^?[a-z]+:\\]|(?!\\[:)[^\\]\\\\])*\\\\W(?:(?>\\\\Q(?s:.*?)(?:\\\\E|$))|\\\\[^Q]|\\[:\\^?[a-z]+:\\]|(?!\\[:)[^\\]\\\\])*\\])\",\"(?:[^0-9A-Za-z_]|$1)\"),\"\\G(?:[^\\\\\\[]|(?>\\\\Q(?s:.*?)(?:\\\\E|$))|\\\\[^Q]|(?>\\[\\^?\\]?(?:(?>\\\\Q(?s:.*?)(?:\\\\E|$))|\\\\[^Q]|\\[:\\^?[a-z]+:\\]|(?!\\[:)[^\\]\\\\])*\\]))*?\\K(\\[\\^\\]?(?:(?>\\\\Q(?s:.*?)(?:\\\\E|$))|\\\\[^WQ]|\\[:\\^?[a-z]+:\\]|(?!\\[:)[^\\]\\\\])*\\\\W(?:(?>\\\\Q(?s:.*?)(?:\\\\E|$))|\\\\[^Q]|\\[:\\^?[a-z]+:\\]|(?!\\[:)[^\\]\\\\])*\\])\",\"(?:(?=[0-9A-Za-z_])$1)\"),\"\\G(?:[^\\\\]|(?>\\\\Q(?s:.*?)(?:\\\\E|$))|\\\\[^WQ])*\\K\\\\W\",\"\\P{Any}\")),_xlfn.LET(_xlpm._regex_pattern,IF(ISERROR(FIND(\"\\d\",_xlpm._regex_pattern)),_xlpm._regex_pattern,_xlfn.REGEXREPLACE(_xlfn.REGEXREPLACE(_xlpm._regex_pattern,\"\\G(?:[^\\\\\\[]|\\\\Q(?s:.*?)(?:\\\\E|$)|\\\\[^dQ]|(?>\\[(?:\\^?\\])?(?:\\\\.|\\[:\\^?[a-z]+:\\]|[^\\]\\\\])*\\]))*\\K\\\\d\",\"[0-9]\"),\"\\G(?:[^\\\\]|\\\\Q(?s:.*?)(?:\\\\E|$)|\\\\[^dQ])*\\K\\\\d\",\"0-9\")),_xlfn.LET(_xlpm._regex_pattern,IF(ISERROR(FIND(\"\\D\",_xlpm._regex_pattern)),_xlpm._regex_pattern,_xlfn.REGEXREPLACE(_xlfn.REGEXREPLACE(_xlpm._regex_pattern,\"\\G(?:[^\\\\\\[]|\\\\Q(?s:.*?)(?:\\\\E|$)|\\\\[^DQ]|(?>\\[(?:\\^?\\])?(?:\\\\.|\\[:\\^?[a-z]+:\\]|[^\\]\\\\])*\\]))*\\K\\\\D\",\"[\\x{0}-\\x{2f}\\x{3a}-\\x{10ffff}]\"),\"\\G(?:[^\\\\]|\\\\Q(?s:.*?)(?:\\\\E|$)|\\\\[^DQ])*\\K\\\\D\",\"\\x{0}-\\x{2f}\\x{3a}-\\x{10ffff}\")),_xlfn.LET(_xlpm._regex_pattern,IF(ISERROR(FIND(\"\\s\",_xlpm._regex_pattern)),_xlpm._regex_pattern,_xlfn.REGEXREPLACE(_xlfn.REGEXREPLACE(_xlpm._regex_pattern,\"\\G(?:[^\\\\\\[]|\\\\Q(?s:.*?)(?:\\\\E|$)|\\\\[^sQ]|(?>\\[(?:\\^?\\])?(?:\\\\.|\\[:\\^?[a-z]+:\\]|[^\\]\\\\])*\\]))*\\K\\\\s\",\"[\\x{9}-\\x{a}\\x{c}-\\x{d}\\x{20}]\"),\"\\G(?:[^\\\\]|\\\\Q(?s:.*?)(?:\\\\E|$)|\\\\[^sQ])*\\K\\\\s\",\"\\x{9}-\\x{a}\\x{c}-\\x{d}\\x{20}\")),_xlfn.LET(_xlpm._regex_pattern,IF(ISERROR(FIND(\"\\S\",_xlpm._regex_pattern)),_xlpm._regex_pattern,_xlfn.REGEXREPLACE(_xlfn.REGEXREPLACE(_xlpm._regex_pattern,\"\\G(?:[^\\\\\\[]|\\\\Q(?s:.*?)(?:\\\\E|$)|\\\\[^SQ]|(?>\\[(?:\\^?\\])?(?:\\\\.|\\[:\\^?[a-z]+:\\]|[^\\]\\\\])*\\]))*\\K\\\\S\",\"[\\x{0}-\\x{8}\\x{b}\\x{e}-\\x{1f}\\x{21}-\\x{10ffff}]\"),\"\\G(?:[^\\\\]|\\\\Q(?s:.*?)(?:\\\\E|$)|\\\\[^SQ])*\\K\\\\S\",\"\\x{0}-\\x{8}\\x{b}\\x{e}-\\x{1f}\\x{21}-\\x{10ffff}\")),_xlfn.LET(_xlpm._regex_pattern,IF(ISERROR(FIND(\"\\b\",_xlpm._regex_pattern))+ISERROR(FIND(\"\\B\",_xlpm._regex_pattern))=2,_xlpm._regex_pattern,_xlfn.REGEXREPLACE(_xlfn.REGEXREPLACE(_xlpm._regex_pattern,\"\\G(?:[^\\\\\\[]|\\\\Q(?s:.*?)(?:\\\\E|$)|\\\\[^bQ]|(?>\\[(?:\\^?\\])?(?:\\\\.|\\[:\\^?[a-z]+:\\]|[^\\]\\\\])*\\]))*\\K\\\\b\",\"(?-i:(?<![A-Za-z0-9_])(?=[A-Za-z0-9_])|(?<=[A-Za-z0-9_])(?![A-Za-z0-9_]))\"),\"\\G(?:[^\\\\\\[]|\\\\Q(?s:.*?)(?:\\\\E|$)|\\\\[^BQ]|(?>\\[(?:\\^?\\])?(?:\\\\.|\\[:\\^?[a-z]+:\\]|[^\\]\\\\])*\\]))*\\K\\\\B\",\"(?-i:(?<=[A-Za-z0-9_])(?=[A-Za-z0-9_])|(?<![A-Za-z0-9_])(?![A-Za-z0-9_]))\")),_xlfn.LET(_xlpm._regex_pattern,IF(ISERROR(FIND(\"\\v\",_xlpm._regex_pattern))+ISERROR(FIND(\"\\V\",_xlpm._regex_pattern))=2,_xlpm._regex_pattern,IF(_xlfn.REGEXTEST(_xlpm._regex_pattern,\"\\G(?:[^\\\\]|\\\\Q(?s:.*?)(?:\\\\E|$)|\\\\[^VQ])*\\K\\\\V\"),#VALUE!,_xlfn.REGEXREPLACE(_xlpm._regex_pattern,\"\\G(?:[^\\\\]|\\\\Q(?s:.*?)(?:\\\\E|$)|\\\\[^vQ])*\\K\\\\v\",\"\\x{B}\"))),_xlfn.LET(_xlpm._regex_value,IF(ISNUMBER(_xlpm._regex_text)+ISLOGICAL(_xlpm._regex_text),#VALUE!,_xlpm._regex_text),_xlfn.IFNA(_xlfn.REGEXEXTRACT(_xlpm._regex_value,_xlpm._regex_pattern,2),_xlfn.REGEXEXTRACT(_xlpm._regex_value,_xlpm._regex_pattern,0))))))))))))",
        "_xlfn.LAMBDA(_xlpm._regex_text,_xlpm._regex_pattern,_xlfn.LET(_xlpm._regex_pattern,IF(_xlfn.REGEXTEST(_xlpm._regex_pattern,IF(_xlfn.REGEXTEST(_xlpm._regex_pattern,\"\\\\(?:[ceghijklmoquyEFGHIJKLMNORTUVXYZ1-9]|[^\\x00-\\x7F])\"),\"\\G(?:(?>\\\\Q(?s:.*?)(?:\\\\E|$))|\\\\[^Q]|[^\\\\])*?\\K\\\\(?:[A-Za-z](?<![aAfntvrbBdDsSwWCpPQxz])|[1-7](?![0-7])|[89]|[^\\x00-\\x7F])\",\"(?!)\"))+_xlfn.REGEXTEST(_xlpm._regex_pattern,IF(_xlfn.REGEXTEST(_xlpm._regex_pattern,\"\\(\\?(?!:|P<|<(?![=!])|[imsU]+(?:-[imsU]+)?[):]|-[imsU]+[):])|\\(\\*\")+_xlfn.REGEXTEST(_xlpm._regex_pattern,\"[*+?}][*+?]\")+_xlfn.REGEXTEST(_xlpm._regex_pattern,\"\\[(?s:.*)\\\\[bB]\"),\"\\G(?:(?>\\\\Q(?s:.*?)(?:\\\\E|$))|\\\\[^Q]|(?>\\[\\^?\\]?(?:(?>\\\\Q(?s:.*?)(?:\\\\E|$))|\\\\[^Q]|\\[:\\^?[a-z]+:\\]|(?!\\[:)[^\\]\\\\])*\\])|[^\\[\\\\])*?\\K(?:(?:\\(\\?(?!:|P<|<(?![=!])|[imsU]+(?:-[imsU]+)?[):]|-[imsU]+[):])|\\(\\*)|(?:[*+?]|\\{(?:0|[1-9][0-9]*)(?:,(?:0|[1-9][0-9]*)?)?\\})(?:[*+]|\\?[?*+])|\\[\\^?\\]?(?:(?>\\\\Q(?s:.*?)(?:\\\\E|$))|\\\\[^Q]|\\[:\\^?[a-z]+:\\]|(?!\\[:)[^\\]\\\\])*?\\\\[bB])\",\"(?!)\")),#VALUE!,IF(ISERROR(FIND(\"\\w\",_xlpm._regex_pattern)),_xlpm._regex_pattern,_xlfn.REGEXREPLACE(_xlfn.REGEXREPLACE(_xlpm._regex_pattern,\"\\G(?:[^\\\\\\[]|(?>\\\\Q(?s:.*?)(?:\\\\E|$))|\\\\[^wQ]|(?>\\[\\^?\\]?(?:(?>\\\\Q(?s:.*?)(?:\\\\E|$))|\\\\[^Q]|\\[:\\^?[a-z]+:\\]|(?!\\[:)[^\\]\\\\])*\\]))*\\K\\\\w\",\"[0-9A-Za-z_]\"),\"\\G(?:[^\\\\]|(?>\\\\Q(?s:.*?)(?:\\\\E|$))|\\\\[^wQ])*\\K\\\\w\",\"0-9A-Za-z_\"))),_xlfn.LET(_xlpm._regex_pattern,IF(ISERROR(FIND(\"\\W\",_xlpm._regex_pattern)),_xlpm._regex_pattern,_xlfn.REGEXREPLACE(_xlfn.REGEXREPLACE(_xlfn.REGEXREPLACE(_xlfn.REGEXREPLACE(_xlpm._regex_pattern,\"\\G(?:[^\\\\\\[]|(?>\\\\Q(?s:.*?)(?:\\\\E|$))|\\\\[^WQ]|(?>\\[\\^?\\]?(?:(?>\\\\Q(?s:.*?)(?:\\\\E|$))|\\\\[^Q]|\\[:\\^?[a-z]+:\\]|(?!\\[:)[^\\]\\\\])*\\]))*\\K\\\\W\",\"[^0-9A-Za-z_]\"),\"\\G(?:[^\\\\\\[]|(?>\\\\Q(?s:.*?)(?:\\\\E|$))|\\\\[^Q]|(?>\\[\\^?\\]?(?:(?>\\\\Q(?s:.*?)(?:\\\\E|$))|\\\\[^Q]|\\[:\\^?[a-z]+:\\]|(?!\\[:)[^\\]\\\\])*\\]))*?\\K(\\[(?!\\^)\\]?(?:(?>\\\\Q(?s:.*?)(?:\\\\E|$))|\\\\[^WQ]|\\[:\\^?[a-z]+:\\]|(?!\\[:)[^\\]\\\\])*\\\\W(?:(?>\\\\Q(?s:.*?)(?:\\\\E|$))|\\\\[^Q]|\\[:\\^?[a-z]+:\\]|(?!\\[:)[^\\]\\\\])*\\])\",\"(?:[^0-9A-Za-z_]|$1)\"),\"\\G(?:[^\\\\\\[]|(?>\\\\Q(?s:.*?)(?:\\\\E|$))|\\\\[^Q]|(?>\\[\\^?\\]?(?:(?>\\\\Q(?s:.*?)(?:\\\\E|$))|\\\\[^Q]|\\[:\\^?[a-z]+:\\]|(?!\\[:)[^\\]\\\\])*\\]))*?\\K(\\[\\^\\]?(?:(?>\\\\Q(?s:.*?)(?:\\\\E|$))|\\\\[^WQ]|\\[:\\^?[a-z]+:\\]|(?!\\[:)[^\\]\\\\])*\\\\W(?:(?>\\\\Q(?s:.*?)(?:\\\\E|$))|\\\\[^Q]|\\[:\\^?[a-z]+:\\]|(?!\\[:)[^\\]\\\\])*\\])\",\"(?:(?=[0-9A-Za-z_])$1)\"),\"\\G(?:[^\\\\]|(?>\\\\Q(?s:.*?)(?:\\\\E|$))|\\\\[^WQ])*\\K\\\\W\",\"\\P{Any}\")),_xlfn.LET(_xlpm._regex_pattern,IF(ISERROR(FIND(\"\\d\",_xlpm._regex_pattern)),_xlpm._regex_pattern,_xlfn.REGEXREPLACE(_xlfn.REGEXREPLACE(_xlpm._regex_pattern,\"\\G(?:[^\\\\\\[]|\\\\Q(?s:.*?)(?:\\\\E|$)|\\\\[^dQ]|(?>\\[(?:\\^?\\])?(?:\\\\.|\\[:\\^?[a-z]+:\\]|[^\\]\\\\])*\\]))*\\K\\\\d\",\"[0-9]\"),\"\\G(?:[^\\\\]|\\\\Q(?s:.*?)(?:\\\\E|$)|\\\\[^dQ])*\\K\\\\d\",\"0-9\")),_xlfn.LET(_xlpm._regex_pattern,IF(ISERROR(FIND(\"\\D\",_xlpm._regex_pattern)),_xlpm._regex_pattern,_xlfn.REGEXREPLACE(_xlfn.REGEXREPLACE(_xlpm._regex_pattern,\"\\G(?:[^\\\\\\[]|\\\\Q(?s:.*?)(?:\\\\E|$)|\\\\[^DQ]|(?>\\[(?:\\^?\\])?(?:\\\\.|\\[:\\^?[a-z]+:\\]|[^\\]\\\\])*\\]))*\\K\\\\D\",\"[\\x{0}-\\x{2f}\\x{3a}-\\x{10ffff}]\"),\"\\G(?:[^\\\\]|\\\\Q(?s:.*?)(?:\\\\E|$)|\\\\[^DQ])*\\K\\\\D\",\"\\x{0}-\\x{2f}\\x{3a}-\\x{10ffff}\")),_xlfn.LET(_xlpm._regex_pattern,IF(ISERROR(FIND(\"\\s\",_xlpm._regex_pattern)),_xlpm._regex_pattern,_xlfn.REGEXREPLACE(_xlfn.REGEXREPLACE(_xlpm._regex_pattern,\"\\G(?:[^\\\\\\[]|\\\\Q(?s:.*?)(?:\\\\E|$)|\\\\[^sQ]|(?>\\[(?:\\^?\\])?(?:\\\\.|\\[:\\^?[a-z]+:\\]|[^\\]\\\\])*\\]))*\\K\\\\s\",\"[\\x{9}-\\x{a}\\x{c}-\\x{d}\\x{20}]\"),\"\\G(?:[^\\\\]|\\\\Q(?s:.*?)(?:\\\\E|$)|\\\\[^sQ])*\\K\\\\s\",\"\\x{9}-\\x{a}\\x{c}-\\x{d}\\x{20}\")),_xlfn.LET(_xlpm._regex_pattern,IF(ISERROR(FIND(\"\\S\",_xlpm._regex_pattern)),_xlpm._regex_pattern,_xlfn.REGEXREPLACE(_xlfn.REGEXREPLACE(_xlpm._regex_pattern,\"\\G(?:[^\\\\\\[]|\\\\Q(?s:.*?)(?:\\\\E|$)|\\\\[^SQ]|(?>\\[(?:\\^?\\])?(?:\\\\.|\\[:\\^?[a-z]+:\\]|[^\\]\\\\])*\\]))*\\K\\\\S\",\"[\\x{0}-\\x{8}\\x{b}\\x{e}-\\x{1f}\\x{21}-\\x{10ffff}]\"),\"\\G(?:[^\\\\]|\\\\Q(?s:.*?)(?:\\\\E|$)|\\\\[^SQ])*\\K\\\\S\",\"\\x{0}-\\x{8}\\x{b}\\x{e}-\\x{1f}\\x{21}-\\x{10ffff}\")),_xlfn.LET(_xlpm._regex_pattern,IF(ISERROR(FIND(\"\\b\",_xlpm._regex_pattern))+ISERROR(FIND(\"\\B\",_xlpm._regex_pattern))=2,_xlpm._regex_pattern,_xlfn.REGEXREPLACE(_xlfn.REGEXREPLACE(_xlpm._regex_pattern,\"\\G(?:[^\\\\\\[]|\\\\Q(?s:.*?)(?:\\\\E|$)|\\\\[^bQ]|(?>\\[(?:\\^?\\])?(?:\\\\.|\\[:\\^?[a-z]+:\\]|[^\\]\\\\])*\\]))*\\K\\\\b\",\"(?-i:(?<![A-Za-z0-9_])(?=[A-Za-z0-9_])|(?<=[A-Za-z0-9_])(?![A-Za-z0-9_]))\"),\"\\G(?:[^\\\\\\[]|\\\\Q(?s:.*?)(?:\\\\E|$)|\\\\[^BQ]|(?>\\[(?:\\^?\\])?(?:\\\\.|\\[:\\^?[a-z]+:\\]|[^\\]\\\\])*\\]))*\\K\\\\B\",\"(?-i:(?<=[A-Za-z0-9_])(?=[A-Za-z0-9_])|(?<![A-Za-z0-9_])(?![A-Za-z0-9_]))\")),_xlfn.LET(_xlpm._regex_pattern,IF(ISERROR(FIND(\"\\v\",_xlpm._regex_pattern))+ISERROR(FIND(\"\\V\",_xlpm._regex_pattern))=2,_xlpm._regex_pattern,IF(_xlfn.REGEXTEST(_xlpm._regex_pattern,\"\\G(?:[^\\\\]|\\\\Q(?s:.*?)(?:\\\\E|$)|\\\\[^VQ])*\\K\\\\V\"),#VALUE!,_xlfn.REGEXREPLACE(_xlpm._regex_pattern,\"\\G(?:[^\\\\]|\\\\Q(?s:.*?)(?:\\\\E|$)|\\\\[^vQ])*\\K\\\\v\",\"\\x{B}\"))),_xlfn.LET(_xlpm._regex_value,IF(ISNUMBER(_xlpm._regex_text)+ISLOGICAL(_xlpm._regex_text),#VALUE!,_xlpm._regex_text),_xlfn.IFNA(_xlfn.REGEXEXTRACT(_xlpm._regex_value,_xlpm._regex_pattern,2),_xlfn.REGEXEXTRACT(_xlpm._regex_value,_xlpm._regex_pattern,0))))))))))))",
        "_xlfn.LAMBDA(_xlpm._regex_text,_xlpm._regex_pattern,_xlfn.LET(_xlpm._regex_pattern,_xlfn.REGEXREPLACE(IF(_xlfn.REGEXTEST(_xlpm._regex_pattern,IF(_xlfn.REGEXTEST(_xlpm._regex_pattern,\"\\\\(?:[ceghijklmoquyEFGHIJKLMNORTUVXYZ1-9]|[^\\x00-\\x7F])\"),\"\\G(?:(?>\\\\Q(?s:.*?)(?:\\\\E|$))|\\\\[^Q]|[^\\\\])*?\\K\\\\(?:[A-Za-z](?<![aAfntvrbBdDsSwWCpPQxz])|[1-7](?![0-7])|[89]|[^\\x00-\\x7F])\",\"(?!)\"))+_xlfn.REGEXTEST(_xlpm._regex_pattern,IF(_xlfn.REGEXTEST(_xlpm._regex_pattern,\"\\(\\?(?!:|P<|<(?![=!])|[imsU]+(?:-[imsU]+)?[):]|-[imsU]+[):])|\\(\\*\")+_xlfn.REGEXTEST(_xlpm._regex_pattern,\"[*+?}][*+?]\")+_xlfn.REGEXTEST(_xlpm._regex_pattern,\"\\[(?s:.*)\\\\[AbBCQz]\"),\"\\G(?:(?>\\\\Q(?s:.*?)(?:\\\\E|$))|\\\\[^Q]|(?>\\[\\^?\\]?(?:(?>\\\\Q(?s:.*?)(?:\\\\E|$))|\\\\[^Q]|\\[:\\^?[a-z]+:\\]|(?!\\[:)[^\\]\\\\])*\\])|[^\\[\\\\])*?\\K(?:(?:\\(\\?(?!:|P<|<(?![=!])|[imsU]+(?:-[imsU]+)?[):]|-[imsU]+[):])|\\(\\*)|(?:[*+?]|\\{(?:0|[1-9][0-9]*)(?:,(?:0|[1-9][0-9]*)?)?\\})(?:[*+]|\\?[?*+])|\\[\\^?\\]?(?:(?>\\\\Q(?s:.*?)(?:\\\\E|$))|\\\\[^Q]|\\[:\\^?[a-z]+:\\]|(?!\\[:)[^\\]\\\\])*?\\\\[AbBCQz])\",\"(?!)\")),#VALUE!,IF(ISERROR(FIND(\"\\w\",_xlpm._regex_pattern)),_xlpm._regex_pattern,_xlfn.REGEXREPLACE(_xlfn.REGEXREPLACE(_xlpm._regex_pattern,\"\\G(?:[^\\\\\\[]|(?>\\\\Q(?s:.*?)(?:\\\\E|$))|\\\\[^wQ]|(?>\\[\\^?\\]?(?:(?>\\\\Q(?s:.*?)(?:\\\\E|$))|\\\\[^Q]|\\[:\\^?[a-z]+:\\]|(?!\\[:)[^\\]\\\\])*\\]))*\\K\\\\w\",\"[0-9A-Za-z_]\"),\"\\G(?:[^\\\\]|(?>\\\\Q(?s:.*?)(?:\\\\E|$))|\\\\[^wQ])*\\K\\\\w\",\"0-9A-Za-z_\"))),IF(_xlfn.REGEXTEST(_xlpm._regex_pattern,\"\\\\[0-7]\"),\"\\G(?:[^\\\\]|(?>\\\\Q(?s:.*?)(?:\\\\E|$))|\\\\[^Q])*?\\K\\\\([0-7]{2,3}|0)\",\"(?!)\"),\"\\o{$1}\"),_xlfn.LET(_xlpm._regex_pattern,IF(ISERROR(FIND(\"\\W\",_xlpm._regex_pattern)),_xlpm._regex_pattern,_xlfn.REGEXREPLACE(_xlfn.REGEXREPLACE(_xlfn.REGEXREPLACE(_xlfn.REGEXREPLACE(_xlpm._regex_pattern,\"\\G(?:[^\\\\\\[]|(?>\\\\Q(?s:.*?)(?:\\\\E|$))|\\\\[^WQ]|(?>\\[\\^?\\]?(?:(?>\\\\Q(?s:.*?)(?:\\\\E|$))|\\\\[^Q]|\\[:\\^?[a-z]+:\\]|(?!\\[:)[^\\]\\\\])*\\]))*\\K\\\\W\",\"[^0-9A-Za-z_]\"),\"\\G(?:[^\\\\\\[]|(?>\\\\Q(?s:.*?)(?:\\\\E|$))|\\\\[^Q]|(?>\\[\\^?\\]?(?:(?>\\\\Q(?s:.*?)(?:\\\\E|$))|\\\\[^Q]|\\[:\\^?[a-z]+:\\]|(?!\\[:)[^\\]\\\\])*\\]))*?\\K(\\[(?!\\^)\\]?(?:(?>\\\\Q(?s:.*?)(?:\\\\E|$))|\\\\[^WQ]|\\[:\\^?[a-z]+:\\]|(?!\\[:)[^\\]\\\\])*\\\\W(?:(?>\\\\Q(?s:.*?)(?:\\\\E|$))|\\\\[^Q]|\\[:\\^?[a-z]+:\\]|(?!\\[:)[^\\]\\\\])*\\])\",\"(?:[^0-9A-Za-z_]|$1)\"),\"\\G(?:[^\\\\\\[]|(?>\\\\Q(?s:.*?)(?:\\\\E|$))|\\\\[^Q]|(?>\\[\\^?\\]?(?:(?>\\\\Q(?s:.*?)(?:\\\\E|$))|\\\\[^Q]|\\[:\\^?[a-z]+:\\]|(?!\\[:)[^\\]\\\\])*\\]))*?\\K(\\[\\^\\]?(?:(?>\\\\Q(?s:.*?)(?:\\\\E|$))|\\\\[^WQ]|\\[:\\^?[a-z]+:\\]|(?!\\[:)[^\\]\\\\])*\\\\W(?:(?>\\\\Q(?s:.*?)(?:\\\\E|$))|\\\\[^Q]|\\[:\\^?[a-z]+:\\]|(?!\\[:)[^\\]\\\\])*\\])\",\"(?:(?=[0-9A-Za-z_])$1)\"),\"\\G(?:[^\\\\]|(?>\\\\Q(?s:.*?)(?:\\\\E|$))|\\\\[^WQ])*\\K\\\\W\",\"\\P{Any}\")),_xlfn.LET(_xlpm._regex_pattern,IF(ISERROR(FIND(\"\\d\",_xlpm._regex_pattern)),_xlpm._regex_pattern,_xlfn.REGEXREPLACE(_xlfn.REGEXREPLACE(_xlpm._regex_pattern,\"\\G(?:[^\\\\\\[]|\\\\Q(?s:.*?)(?:\\\\E|$)|\\\\[^dQ]|(?>\\[(?:\\^?\\])?(?:\\\\.|\\[:\\^?[a-z]+:\\]|[^\\]\\\\])*\\]))*\\K\\\\d\",\"[0-9]\"),\"\\G(?:[^\\\\]|\\\\Q(?s:.*?)(?:\\\\E|$)|\\\\[^dQ])*\\K\\\\d\",\"0-9\")),_xlfn.LET(_xlpm._regex_pattern,IF(ISERROR(FIND(\"\\D\",_xlpm._regex_pattern)),_xlpm._regex_pattern,_xlfn.REGEXREPLACE(_xlfn.REGEXREPLACE(_xlpm._regex_pattern,\"\\G(?:[^\\\\\\[]|\\\\Q(?s:.*?)(?:\\\\E|$)|\\\\[^DQ]|(?>\\[(?:\\^?\\])?(?:\\\\.|\\[:\\^?[a-z]+:\\]|[^\\]\\\\])*\\]))*\\K\\\\D\",\"[\\x{0}-\\x{2f}\\x{3a}-\\x{10ffff}]\"),\"\\G(?:[^\\\\]|\\\\Q(?s:.*?)(?:\\\\E|$)|\\\\[^DQ])*\\K\\\\D\",\"\\x{0}-\\x{2f}\\x{3a}-\\x{10ffff}\")),_xlfn.LET(_xlpm._regex_pattern,IF(ISERROR(FIND(\"\\s\",_xlpm._regex_pattern)),_xlpm._regex_pattern,_xlfn.REGEXREPLACE(_xlfn.REGEXREPLACE(_xlpm._regex_pattern,\"\\G(?:[^\\\\\\[]|\\\\Q(?s:.*?)(?:\\\\E|$)|\\\\[^sQ]|(?>\\[(?:\\^?\\])?(?:\\\\.|\\[:\\^?[a-z]+:\\]|[^\\]\\\\])*\\]))*\\K\\\\s\",\"[\\x{9}-\\x{a}\\x{c}-\\x{d}\\x{20}]\"),\"\\G(?:[^\\\\]|\\\\Q(?s:.*?)(?:\\\\E|$)|\\\\[^sQ])*\\K\\\\s\",\"\\x{9}-\\x{a}\\x{c}-\\x{d}\\x{20}\")),_xlfn.LET(_xlpm._regex_pattern,IF(ISERROR(FIND(\"\\S\",_xlpm._regex_pattern)),_xlpm._regex_pattern,_xlfn.REGEXREPLACE(_xlfn.REGEXREPLACE(_xlpm._regex_pattern,\"\\G(?:[^\\\\\\[]|\\\\Q(?s:.*?)(?:\\\\E|$)|\\\\[^SQ]|(?>\\[(?:\\^?\\])?(?:\\\\.|\\[:\\^?[a-z]+:\\]|[^\\]\\\\])*\\]))*\\K\\\\S\",\"[\\x{0}-\\x{8}\\x{b}\\x{e}-\\x{1f}\\x{21}-\\x{10ffff}]\"),\"\\G(?:[^\\\\]|\\\\Q(?s:.*?)(?:\\\\E|$)|\\\\[^SQ])*\\K\\\\S\",\"\\x{0}-\\x{8}\\x{b}\\x{e}-\\x{1f}\\x{21}-\\x{10ffff}\")),_xlfn.LET(_xlpm._regex_pattern,IF(ISERROR(FIND(\"\\b\",_xlpm._regex_pattern))+ISERROR(FIND(\"\\B\",_xlpm._regex_pattern))=2,_xlpm._regex_pattern,_xlfn.REGEXREPLACE(_xlfn.REGEXREPLACE(_xlpm._regex_pattern,\"\\G(?:[^\\\\\\[]|\\\\Q(?s:.*?)(?:\\\\E|$)|\\\\[^bQ]|(?>\\[(?:\\^?\\])?(?:\\\\.|\\[:\\^?[a-z]+:\\]|[^\\]\\\\])*\\]))*\\K\\\\b\",\"(?-i:(?<![A-Za-z0-9_])(?=[A-Za-z0-9_])|(?<=[A-Za-z0-9_])(?![A-Za-z0-9_]))\"),\"\\G(?:[^\\\\\\[]|\\\\Q(?s:.*?)(?:\\\\E|$)|\\\\[^BQ]|(?>\\[(?:\\^?\\])?(?:\\\\.|\\[:\\^?[a-z]+:\\]|[^\\]\\\\])*\\]))*\\K\\\\B\",\"(?-i:(?<=[A-Za-z0-9_])(?=[A-Za-z0-9_])|(?<![A-Za-z0-9_])(?![A-Za-z0-9_]))\")),_xlfn.LET(_xlpm._regex_pattern,IF(ISERROR(FIND(\"\\v\",_xlpm._regex_pattern))+ISERROR(FIND(\"\\V\",_xlpm._regex_pattern))=2,_xlpm._regex_pattern,IF(_xlfn.REGEXTEST(_xlpm._regex_pattern,\"\\G(?:[^\\\\]|\\\\Q(?s:.*?)(?:\\\\E|$)|\\\\[^VQ])*\\K\\\\V\"),#VALUE!,_xlfn.REGEXREPLACE(_xlpm._regex_pattern,\"\\G(?:[^\\\\]|\\\\Q(?s:.*?)(?:\\\\E|$)|\\\\[^vQ])*\\K\\\\v\",\"\\x{B}\"))),_xlfn.LET(_xlpm._regex_value,IF(ISNUMBER(_xlpm._regex_text)+ISLOGICAL(_xlpm._regex_text),#VALUE!,_xlpm._regex_text),_xlfn.IFNA(_xlfn.REGEXEXTRACT(_xlpm._regex_value,_xlpm._regex_pattern,2),_xlfn.REGEXEXTRACT(_xlpm._regex_value,_xlpm._regex_pattern,0))))))))))))",
        "_xlfn.LAMBDA(_xlpm._regex_text,_xlpm._regex_pattern,_xlfn.LET(_xlpm._regex_pattern,_xlfn.LET(_xlpm._regex_repeat_source,_xlfn.REGEXREPLACE(IF(_xlfn.REGEXTEST(_xlpm._regex_pattern,IF(_xlfn.REGEXTEST(_xlpm._regex_pattern,\"\\\\(?:[ceghijklmoquyEFGHIJKLMNORTUVXYZ1-9]|[^\\x00-\\x7F])\"),\"\\G(?:(?>\\\\Q(?s:.*?)(?:\\\\E|$))|\\\\[^Q]|[^\\\\])*?\\K\\\\(?:[A-Za-z](?<![aAfntvrbBdDsSwWCpPQxz])|[1-7](?![0-7])|[89]|[^\\x00-\\x7F])\",\"(?!)\"))+_xlfn.REGEXTEST(_xlpm._regex_pattern,IF(_xlfn.REGEXTEST(_xlpm._regex_pattern,\"\\(\\?(?!:|P<|<(?![=!])|[imsU]+(?:-[imsU]+)?[):]|-[imsU]+[):])|\\(\\*\")+_xlfn.REGEXTEST(_xlpm._regex_pattern,\"[*+?}](?:[*+?]|\\{)\")+_xlfn.REGEXTEST(_xlpm._regex_pattern,\"\\[(?s:.*)\\\\[AbBCQz]\"),\"\\G(?:(?>\\\\Q(?s:.*?)(?:\\\\E|$))|\\\\[^Q]|(?>\\[\\^?\\]?(?:(?>\\\\Q(?s:.*?)(?:\\\\E|$))|\\\\[^Q]|\\[:\\^?[a-z]+:\\]|(?!\\[:)[^\\]\\\\])*\\])|[^\\[\\\\])*?\\K(?:(?:\\(\\?(?!:|P<|<(?![=!])|[imsU]+(?:-[imsU]+)?[):]|-[imsU]+[):])|\\(\\*)|(?:[*+?]|\\{(?:0|[1-9][0-9]{0,8})(?:,(?:0|[1-9][0-9]{0,8})?)?\\})(?>\\??)(?:[*+?]|\\{(?:0|[1-9][0-9]{0,8})(?:,(?:0|[1-9][0-9]{0,8})?)?\\})|\\[\\^?\\]?(?:(?>\\\\Q(?s:.*?)(?:\\\\E|$))|\\\\[^Q]|\\[:\\^?[a-z]+:\\]|(?!\\[:)[^\\]\\\\])*?\\\\[AbBCQz])\",\"(?!)\")),#VALUE!,IF(ISERROR(FIND(\"\\w\",_xlpm._regex_pattern)),_xlpm._regex_pattern,_xlfn.REGEXREPLACE(_xlfn.REGEXREPLACE(_xlpm._regex_pattern,\"\\G(?:[^\\\\\\[]|(?>\\\\Q(?s:.*?)(?:\\\\E|$))|\\\\[^wQ]|(?>\\[\\^?\\]?(?:(?>\\\\Q(?s:.*?)(?:\\\\E|$))|\\\\[^Q]|\\[:\\^?[a-z]+:\\]|(?!\\[:)[^\\]\\\\])*\\]))*\\K\\\\w\",\"[0-9A-Za-z_]\"),\"\\G(?:[^\\\\]|(?>\\\\Q(?s:.*?)(?:\\\\E|$))|\\\\[^wQ])*\\K\\\\w\",\"0-9A-Za-z_\"))),IF(_xlfn.REGEXTEST(_xlpm._regex_pattern,\"\\\\[0-7]\"),\"\\G(?:[^\\\\]|(?>\\\\Q(?s:.*?)(?:\\\\E|$))|\\\\[^Q])*?\\K\\\\([0-7]{2,3}|0)\",\"(?!)\"),\"\\o{$1}\"),_xlpm._regex_repeat_checked,_xlfn.MAP(_xlpm._regex_repeat_source,_xlfn.LAMBDA(_xlpm._regex_repeat_pat,_xlfn.LET(_xlpm._regex_repeat_has,NOT(ISERROR(FIND(\"{\",_xlpm._regex_repeat_pat))),IF(_xlpm._regex_repeat_has,IF(ISERROR(_xlfn.REDUCE(\"1,1|\",_xlfn.REGEXEXTRACT(\" \"&IF(_xlpm._regex_repeat_has,_xlpm._regex_repeat_pat,\"\"),IF(_xlpm._regex_repeat_has,\"(?>\\\\Q(?s:.*?)(?:\\\\E|$))|(?>\\\\(?:[xo]\\{[0-9A-Fa-f]+\\}|[pP]\\{[^}]+\\}|[^Q]))|(?>\\[\\^?\\]?(?:\\\\.|\\[:\\^?[a-z]+:\\]|(?!\\[:)[^\\]\\\\])*\\])|\\(\\?(?:P?<[^>]*>|[imsU]*(?:-[imsU]+)?[:)])|[()]|\\{(?:0|[1-9][0-9]{0,8})(?:,(?:0|[1-9][0-9]{0,8})?)?\\}|(?s:.)\",\"(?s:.)\"),1),_xlfn.LAMBDA(_xlpm._regex_repeat_st,_xlpm._regex_repeat_tk,_xlfn.LET(_xlpm._regex_repeat_hi,--_xlfn.TEXTBEFORE(_xlpm._regex_repeat_st,\",\"),_xlpm._regex_repeat_last,--_xlfn.TEXTBEFORE(_xlfn.TEXTAFTER(_xlpm._regex_repeat_st,\",\"),\"|\"),_xlpm._regex_repeat_stack,_xlfn.TEXTAFTER(_xlpm._regex_repeat_st,\"|\"),_xlpm._regex_repeat_kind,LEFT(_xlpm._regex_repeat_tk,1),IF(_xlpm._regex_repeat_kind=\"(\",IF(RIGHT(_xlpm._regex_repeat_tk,1)=\")\",_xlpm._regex_repeat_st,\"1,1|\"&_xlpm._regex_repeat_st),IF(_xlpm._regex_repeat_tk=\")\",MAX(--_xlfn.TEXTBEFORE(_xlpm._regex_repeat_stack,\",\"),_xlpm._regex_repeat_hi)&\",\"&_xlpm._regex_repeat_hi&\"|\"&_xlfn.TEXTAFTER(_xlpm._regex_repeat_stack,\"|\"),IF(AND(_xlpm._regex_repeat_kind=\"{\",LEN(_xlpm._regex_repeat_tk)>1),_xlfn.LET(_xlpm._regex_repeat_cnt,MAX(--_xlfn.REGEXEXTRACT(_xlpm._regex_repeat_tk,\"[0-9]+\",1)),_xlpm._regex_repeat_weight,_xlpm._regex_repeat_last*MAX(1,_xlpm._regex_repeat_cnt),IF(_xlpm._regex_repeat_weight>1000,#VALUE!,MAX(_xlpm._regex_repeat_hi,_xlpm._regex_repeat_weight)&\",\"&_xlpm._regex_repeat_weight&\"|\"&_xlpm._regex_repeat_stack)),IF(OR(_xlpm._regex_repeat_tk=\"*\",_xlpm._regex_repeat_tk=\"+\",_xlpm._regex_repeat_tk=\"?\",_xlpm._regex_repeat_tk=\"\\Q\\E\"),_xlpm._regex_repeat_st,_xlpm._regex_repeat_hi&\",1|\"&_xlpm._regex_repeat_stack)))))))),#VALUE!,_xlfn.REGEXREPLACE(_xlpm._regex_repeat_pat,IF(_xlpm._regex_repeat_has,\"\\G(?:[^\\\\\\[]|(?>\\\\Q(?s:.*?)(?:\\\\E|$))|(?>\\\\(?:[xo]\\{[0-9A-Fa-f]+\\}|[pP]\\{[^}]+\\}|[^Q]))|(?>\\[\\^?\\]?(?:\\\\.|\\[:\\^?[a-z]+:\\]|(?!\\[:)[^\\]\\\\])*\\]))*?\\K\\{(?!(?:0|[1-9][0-9]{0,8})(?:,(?:0|[1-9][0-9]{0,8})?)?\\})\",\"(?!)\"),\"\\{\",0)),_xlpm._regex_repeat_pat)))),IF(TYPE(_xlpm._regex_repeat_source)=64,_xlpm._regex_repeat_checked,INDEX(_xlpm._regex_repeat_checked,1,1))),_xlfn.LET(_xlpm._regex_pattern,IF(ISERROR(FIND(\"\\W\",_xlpm._regex_pattern)),_xlpm._regex_pattern,_xlfn.REGEXREPLACE(_xlfn.REGEXREPLACE(_xlfn.REGEXREPLACE(_xlfn.REGEXREPLACE(_xlpm._regex_pattern,\"\\G(?:[^\\\\\\[]|(?>\\\\Q(?s:.*?)(?:\\\\E|$))|\\\\[^WQ]|(?>\\[\\^?\\]?(?:(?>\\\\Q(?s:.*?)(?:\\\\E|$))|\\\\[^Q]|\\[:\\^?[a-z]+:\\]|(?!\\[:)[^\\]\\\\])*\\]))*\\K\\\\W\",\"[^0-9A-Za-z_]\"),\"\\G(?:[^\\\\\\[]|(?>\\\\Q(?s:.*?)(?:\\\\E|$))|\\\\[^Q]|(?>\\[\\^?\\]?(?:(?>\\\\Q(?s:.*?)(?:\\\\E|$))|\\\\[^Q]|\\[:\\^?[a-z]+:\\]|(?!\\[:)[^\\]\\\\])*\\]))*?\\K(\\[(?!\\^)\\]?(?:(?>\\\\Q(?s:.*?)(?:\\\\E|$))|\\\\[^WQ]|\\[:\\^?[a-z]+:\\]|(?!\\[:)[^\\]\\\\])*\\\\W(?:(?>\\\\Q(?s:.*?)(?:\\\\E|$))|\\\\[^Q]|\\[:\\^?[a-z]+:\\]|(?!\\[:)[^\\]\\\\])*\\])\",\"(?:[^0-9A-Za-z_]|$1)\"),\"\\G(?:[^\\\\\\[]|(?>\\\\Q(?s:.*?)(?:\\\\E|$))|\\\\[^Q]|(?>\\[\\^?\\]?(?:(?>\\\\Q(?s:.*?)(?:\\\\E|$))|\\\\[^Q]|\\[:\\^?[a-z]+:\\]|(?!\\[:)[^\\]\\\\])*\\]))*?\\K(\\[\\^\\]?(?:(?>\\\\Q(?s:.*?)(?:\\\\E|$))|\\\\[^WQ]|\\[:\\^?[a-z]+:\\]|(?!\\[:)[^\\]\\\\])*\\\\W(?:(?>\\\\Q(?s:.*?)(?:\\\\E|$))|\\\\[^Q]|\\[:\\^?[a-z]+:\\]|(?!\\[:)[^\\]\\\\])*\\])\",\"(?:(?=[0-9A-Za-z_])$1)\"),\"\\G(?:[^\\\\]|(?>\\\\Q(?s:.*?)(?:\\\\E|$))|\\\\[^WQ])*\\K\\\\W\",\"\\P{Any}\")),_xlfn.LET(_xlpm._regex_pattern,IF(ISERROR(FIND(\"\\d\",_xlpm._regex_pattern)),_xlpm._regex_pattern,_xlfn.REGEXREPLACE(_xlfn.REGEXREPLACE(_xlpm._regex_pattern,\"\\G(?:[^\\\\\\[]|\\\\Q(?s:.*?)(?:\\\\E|$)|\\\\[^dQ]|(?>\\[(?:\\^?\\])?(?:\\\\.|\\[:\\^?[a-z]+:\\]|[^\\]\\\\])*\\]))*\\K\\\\d\",\"[0-9]\"),\"\\G(?:[^\\\\]|\\\\Q(?s:.*?)(?:\\\\E|$)|\\\\[^dQ])*\\K\\\\d\",\"0-9\")),_xlfn.LET(_xlpm._regex_pattern,IF(ISERROR(FIND(\"\\D\",_xlpm._regex_pattern)),_xlpm._regex_pattern,_xlfn.REGEXREPLACE(_xlfn.REGEXREPLACE(_xlpm._regex_pattern,\"\\G(?:[^\\\\\\[]|\\\\Q(?s:.*?)(?:\\\\E|$)|\\\\[^DQ]|(?>\\[(?:\\^?\\])?(?:\\\\.|\\[:\\^?[a-z]+:\\]|[^\\]\\\\])*\\]))*\\K\\\\D\",\"[\\x{0}-\\x{2f}\\x{3a}-\\x{10ffff}]\"),\"\\G(?:[^\\\\]|\\\\Q(?s:.*?)(?:\\\\E|$)|\\\\[^DQ])*\\K\\\\D\",\"\\x{0}-\\x{2f}\\x{3a}-\\x{10ffff}\")),_xlfn.LET(_xlpm._regex_pattern,IF(ISERROR(FIND(\"\\s\",_xlpm._regex_pattern)),_xlpm._regex_pattern,_xlfn.REGEXREPLACE(_xlfn.REGEXREPLACE(_xlpm._regex_pattern,\"\\G(?:[^\\\\\\[]|\\\\Q(?s:.*?)(?:\\\\E|$)|\\\\[^sQ]|(?>\\[(?:\\^?\\])?(?:\\\\.|\\[:\\^?[a-z]+:\\]|[^\\]\\\\])*\\]))*\\K\\\\s\",\"[\\x{9}-\\x{a}\\x{c}-\\x{d}\\x{20}]\"),\"\\G(?:[^\\\\]|\\\\Q(?s:.*?)(?:\\\\E|$)|\\\\[^sQ])*\\K\\\\s\",\"\\x{9}-\\x{a}\\x{c}-\\x{d}\\x{20}\")),_xlfn.LET(_xlpm._regex_pattern,IF(ISERROR(FIND(\"\\S\",_xlpm._regex_pattern)),_xlpm._regex_pattern,_xlfn.REGEXREPLACE(_xlfn.REGEXREPLACE(_xlpm._regex_pattern,\"\\G(?:[^\\\\\\[]|\\\\Q(?s:.*?)(?:\\\\E|$)|\\\\[^SQ]|(?>\\[(?:\\^?\\])?(?:\\\\.|\\[:\\^?[a-z]+:\\]|[^\\]\\\\])*\\]))*\\K\\\\S\",\"[\\x{0}-\\x{8}\\x{b}\\x{e}-\\x{1f}\\x{21}-\\x{10ffff}]\"),\"\\G(?:[^\\\\]|\\\\Q(?s:.*?)(?:\\\\E|$)|\\\\[^SQ])*\\K\\\\S\",\"\\x{0}-\\x{8}\\x{b}\\x{e}-\\x{1f}\\x{21}-\\x{10ffff}\")),_xlfn.LET(_xlpm._regex_pattern,IF(ISERROR(FIND(\"\\b\",_xlpm._regex_pattern))+ISERROR(FIND(\"\\B\",_xlpm._regex_pattern))=2,_xlpm._regex_pattern,_xlfn.REGEXREPLACE(_xlfn.REGEXREPLACE(_xlpm._regex_pattern,\"\\G(?:[^\\\\\\[]|\\\\Q(?s:.*?)(?:\\\\E|$)|\\\\[^bQ]|(?>\\[(?:\\^?\\])?(?:\\\\.|\\[:\\^?[a-z]+:\\]|[^\\]\\\\])*\\]))*\\K\\\\b\",\"(?-i:(?<![A-Za-z0-9_])(?=[A-Za-z0-9_])|(?<=[A-Za-z0-9_])(?![A-Za-z0-9_]))\"),\"\\G(?:[^\\\\\\[]|\\\\Q(?s:.*?)(?:\\\\E|$)|\\\\[^BQ]|(?>\\[(?:\\^?\\])?(?:\\\\.|\\[:\\^?[a-z]+:\\]|[^\\]\\\\])*\\]))*\\K\\\\B\",\"(?-i:(?<=[A-Za-z0-9_])(?=[A-Za-z0-9_])|(?<![A-Za-z0-9_])(?![A-Za-z0-9_]))\")),_xlfn.LET(_xlpm._regex_pattern,IF(ISERROR(FIND(\"\\v\",_xlpm._regex_pattern))+ISERROR(FIND(\"\\V\",_xlpm._regex_pattern))=2,_xlpm._regex_pattern,IF(_xlfn.REGEXTEST(_xlpm._regex_pattern,\"\\G(?:[^\\\\]|\\\\Q(?s:.*?)(?:\\\\E|$)|\\\\[^VQ])*\\K\\\\V\"),#VALUE!,_xlfn.REGEXREPLACE(_xlpm._regex_pattern,\"\\G(?:[^\\\\]|\\\\Q(?s:.*?)(?:\\\\E|$)|\\\\[^vQ])*\\K\\\\v\",\"\\x{B}\"))),_xlfn.LET(_xlpm._regex_value,IF(ISNUMBER(_xlpm._regex_text)+ISLOGICAL(_xlpm._regex_text),#VALUE!,_xlpm._regex_text),_xlfn.IFNA(_xlfn.REGEXEXTRACT(_xlpm._regex_value,_xlpm._regex_pattern,2),_xlfn.REGEXEXTRACT(_xlpm._regex_value,_xlpm._regex_pattern,0))))))))))))",
        "_xlfn.LAMBDA(_xlpm._a,_xlpm._b,_xlfn.LET(_xlpm._b,_xlfn.LET(_xlpm._c,_xlfn.REGEXREPLACE(IF(_xlfn.REGEXTEST(_xlpm._b,IF(_xlfn.REGEXTEST(_xlpm._b,\"\\\\(?:[ceghijklmoquyEFGHIJKLMNORTUVXYZ1-9]|[^\\x00-\\x7F])\"),\"\\G(?:(?>\\\\Q(?s:.*?)(?:\\\\E|$))|\\\\[^Q]|[^\\\\])*?\\K\\\\(?:[A-Za-z](?<![aAfntvrbBdDsSwWCpPQxz])|[1-7](?![0-7])|[89]|[^\\x00-\\x7F])\",\"(?!)\"))+_xlfn.REGEXTEST(_xlpm._b,IF(_xlfn.REGEXTEST(_xlpm._b,\"\\(\\?(?!:|P<|<(?![=!])|[imsU]+(?:-[imsU]+)?[):]|-[imsU]+[):])|\\(\\*\")+_xlfn.REGEXTEST(_xlpm._b,\"[*+?}](?:[*+?]|\\{)\")+_xlfn.REGEXTEST(_xlpm._b,\"\\[(?s:.*)\\\\[AbBCQz]\"),\"\\G(?:(?>\\\\Q(?s:.*?)(?:\\\\E|$))|\\\\[^Q]|(?>\\[\\^?\\]?(?:(?>\\\\Q(?s:.*?)(?:\\\\E|$))|\\\\[^Q]|\\[:\\^?[a-z]+:\\]|(?!\\[:)[^\\]\\\\])*\\])|[^\\[\\\\])*?\\K(?:(?:\\(\\?(?!:|P<|<(?![=!])|[imsU]+(?:-[imsU]+)?[):]|-[imsU]+[):])|\\(\\*)|(?:[*+?]|\\{(?:0|[1-9][0-9]{0,8})(?:,(?:0|[1-9][0-9]{0,8})?)?\\})(?>\\??)(?:[*+?]|\\{(?:0|[1-9][0-9]{0,8})(?:,(?:0|[1-9][0-9]{0,8})?)?\\})|\\[\\^?\\]?(?:(?>\\\\Q(?s:.*?)(?:\\\\E|$))|\\\\[^Q]|\\[:\\^?[a-z]+:\\]|(?!\\[:)[^\\]\\\\])*?\\\\[AbBCQz])\",\"(?!)\")),#VALUE!,IF(ISERROR(FIND(\"\\w\",_xlpm._b)),_xlpm._b,_xlfn.REGEXREPLACE(_xlfn.REGEXREPLACE(_xlpm._b,\"\\G(?:[^\\\\\\[]|(?>\\\\Q(?s:.*?)(?:\\\\E|$))|\\\\[^wQ]|(?>\\[\\^?\\]?(?:(?>\\\\Q(?s:.*?)(?:\\\\E|$))|\\\\[^Q]|\\[:\\^?[a-z]+:\\]|(?!\\[:)[^\\]\\\\])*\\]))*\\K\\\\w\",\"[0-9A-Za-z_]\"),\"\\G(?:[^\\\\]|(?>\\\\Q(?s:.*?)(?:\\\\E|$))|\\\\[^wQ])*\\K\\\\w\",\"0-9A-Za-z_\"))),IF(_xlfn.REGEXTEST(_xlpm._b,\"\\\\[0-7]\"),\"\\G(?:[^\\\\]|(?>\\\\Q(?s:.*?)(?:\\\\E|$))|\\\\[^Q])*?\\K\\\\([0-7]{2,3}|0)\",\"(?!)\"),\"\\o{$1}\"),_xlpm._d,_xlfn.MAP(_xlpm._c,_xlfn.LAMBDA(_xlpm._e,IF(OR(NOT(ISERROR(FIND(\"{\",_xlpm._e))),IF(ISERROR(FIND(\"(?\",_xlpm._e))+ISERROR(FIND(\"\\Q\",_xlpm._e))=2,FALSE,_xlfn.REGEXTEST(_xlpm._e,\"(?:\\(\\?[imsU-]+\\)|\\\\Q\\\\E)[*+?]\"))),IFERROR(_xlfn.LET(_xlpm._f,_xlfn.REDUCE(_xlfn.HSTACK(1,1,0,0,\"\",\"\",\"\"),_xlfn.REGEXEXTRACT(_xlpm._e,\"(?>\\\\Q(?s:.*?)(?:\\\\E|$))|(?>\\\\(?:x(?:\\{[0-9A-Fa-f]+\\}|[0-9A-Fa-f]{2})|o\\{[0-7]+\\}|[pP](?:\\{[^}]+\\}|[A-Za-z])|[^Q]))|(?>\\[\\^?\\]?(?:\\\\.|\\[:\\^?[a-z]+:\\]|(?!\\[:)[^\\]\\\\])*\\])|\\(\\?(?:P?<[^>]*>|[imsU]*(?:-[imsU]+)?[:)])|(?:[*+?]|\\{(?:0|[1-9][0-9]{0,8})(?:,(?:0|[1-9][0-9]{0,8})?)?\\})\\??|(?s:.)\",1),_xlfn.LAMBDA(_xlpm._g,_xlpm._h,_xlfn.LET(_xlpm._i,INDEX(_xlpm._g,1,1),_xlpm._j,INDEX(_xlpm._g,1,2),_xlpm._k,INDEX(_xlpm._g,1,3),_xlpm._l,INDEX(_xlpm._g,1,4),_xlpm._m,INDEX(_xlpm._g,1,5),_xlpm._n,INDEX(_xlpm._g,1,6),_xlpm._o,INDEX(_xlpm._g,1,7),_xlpm._p,LEFT(_xlpm._h,1),IF(_xlpm._p=\"(\",_xlfn.LET(_xlpm._q,_xlfn.REGEXTEST(_xlpm._h,\"^\\(\\?[imsU]*(?:-[imsU]+)?[:)]$\"),_xlpm._r,IF(_xlpm._q,SUBSTITUTE(SUBSTITUTE(SUBSTITUTE(SUBSTITUTE(_xlpm._h,\"U\",\"\"),\"-)\",\")\"),\"-:\",\":\"),\"(?)\",\"\"),_xlpm._h),_xlpm._s,IF(_xlpm._q,IF(ISNUMBER(FIND(\"U\",_xlfn.TEXTAFTER(_xlpm._h&\"-\",\"-\"))),0,IF(ISNUMBER(FIND(\"U\",_xlfn.TEXTBEFORE(_xlpm._h&\"-\",\"-\"))),1,_xlpm._l)),_xlpm._l),IF(RIGHT(_xlpm._h,1)=\")\",_xlfn.HSTACK(_xlpm._i,_xlpm._j,_xlpm._k,_xlpm._s,_xlpm._m,_xlpm._n,_xlpm._o&_xlpm._r),_xlfn.HSTACK(1,1,0,_xlpm._s,_xlpm._i&\",\"&(LEN(_xlpm._n&_xlpm._o)+1)&\",\"&_xlpm._l&\"|\"&_xlpm._m,_xlpm._n&_xlpm._o&_xlpm._r,\"\"))),IF(_xlpm._h=\")\",_xlfn.LET(_xlpm._t,_xlfn.TEXTBEFORE(_xlpm._m,\"|\"),_xlpm._u,--_xlfn.TEXTBEFORE(_xlpm._t,\",\"),_xlpm._v,--_xlfn.TEXTBEFORE(_xlfn.TEXTAFTER(_xlpm._t,\",\"),\",\"),_xlpm._w,--_xlfn.TEXTAFTER(_xlpm._t,\",\",2),_xlfn.HSTACK(MAX(_xlpm._i,_xlpm._u),_xlpm._i,_xlpm._v,_xlpm._w,_xlfn.TEXTAFTER(_xlpm._m,\"|\"),_xlpm._n&_xlpm._o&_xlpm._h,\"\")),IF(_xlfn.REGEXTEST(_xlpm._h,\"^(?:[*+?]|\\{(?:0|[1-9][0-9]{0,8})(?:,(?:0|[1-9][0-9]{0,8})?)?\\})\\??$\"),_xlfn.LET(_xlpm._x,AND(LEN(_xlpm._h)>1,RIGHT(_xlpm._h,1)=\"?\"),_xlpm._y,LEFT(_xlpm._h,LEN(_xlpm._h)-_xlpm._x),_xlpm._z,_xlpm._j*IF(_xlpm._p=\"{\",MAX(1,--_xlfn.REGEXEXTRACT(_xlpm._y,\"[0-9]+\",1)),1),IF(OR(_xlpm._k=0,_xlpm._z>1000),#VALUE!,_xlfn.HSTACK(MAX(_xlpm._i,_xlpm._z),_xlpm._z,_xlpm._k,_xlpm._l,_xlpm._m,LEFT(_xlpm._n,_xlpm._k-1)&\"(?:\"&MID(_xlpm._n,_xlpm._k,LEN(_xlpm._n))&\")\"&_xlpm._y&IF(--_xlpm._x<>_xlpm._l,\"?\",\"\"),_xlpm._o))),IF(LEFT(_xlpm._h,2)=\"\\Q\",_xlfn.LET(_xlpm._aa,MID(_xlpm._h,3,LEN(_xlpm._h)-IF(RIGHT(_xlpm._h,2)=\"\\E\",4,2)),IF(_xlpm._aa=\"\",_xlpm._g,_xlfn.LET(_xlpm._ab,_xlfn.REGEXEXTRACT(_xlpm._aa,\"(?s:.)$\",0),_xlpm._ac,_xlpm._n&_xlpm._o&\"\\Q\"&LEFT(_xlpm._aa,LEN(_xlpm._aa)-LEN(_xlpm._ab))&\"\\E\",_xlfn.HSTACK(_xlpm._i,1,LEN(_xlpm._ac)+1,_xlpm._l,_xlpm._m,_xlpm._ac&\"\\Q\"&_xlpm._ab&\"\\E\",\"\")))),_xlfn.HSTACK(_xlpm._i,1,IF(_xlpm._h=\"|\",0,LEN(_xlpm._n&_xlpm._o)+1),_xlpm._l,_xlpm._m,_xlpm._n&_xlpm._o&IF(_xlpm._h=\"{\",\"\\{\",_xlpm._h),\"\")))))))),INDEX(_xlpm._f,1,6)&INDEX(_xlpm._f,1,7)),#VALUE!),_xlpm._e))),IF(TYPE(_xlpm._c)=64,_xlpm._d,INDEX(_xlpm._d,1,1))),_xlfn.LET(_xlpm._b,IF(ISERROR(FIND(\"\\W\",_xlpm._b)),_xlpm._b,_xlfn.REGEXREPLACE(_xlfn.REGEXREPLACE(_xlfn.REGEXREPLACE(_xlfn.REGEXREPLACE(_xlpm._b,\"\\G(?:[^\\\\\\[]|(?>\\\\Q(?s:.*?)(?:\\\\E|$))|\\\\[^WQ]|(?>\\[\\^?\\]?(?:(?>\\\\Q(?s:.*?)(?:\\\\E|$))|\\\\[^Q]|\\[:\\^?[a-z]+:\\]|(?!\\[:)[^\\]\\\\])*\\]))*\\K\\\\W\",\"[^0-9A-Za-z_]\"),\"\\G(?:[^\\\\\\[]|(?>\\\\Q(?s:.*?)(?:\\\\E|$))|\\\\[^Q]|(?>\\[\\^?\\]?(?:(?>\\\\Q(?s:.*?)(?:\\\\E|$))|\\\\[^Q]|\\[:\\^?[a-z]+:\\]|(?!\\[:)[^\\]\\\\])*\\]))*?\\K(\\[(?!\\^)\\]?(?:(?>\\\\Q(?s:.*?)(?:\\\\E|$))|\\\\[^WQ]|\\[:\\^?[a-z]+:\\]|(?!\\[:)[^\\]\\\\])*\\\\W(?:(?>\\\\Q(?s:.*?)(?:\\\\E|$))|\\\\[^Q]|\\[:\\^?[a-z]+:\\]|(?!\\[:)[^\\]\\\\])*\\])\",\"(?:[^0-9A-Za-z_]|$1)\"),\"\\G(?:[^\\\\\\[]|(?>\\\\Q(?s:.*?)(?:\\\\E|$))|\\\\[^Q]|(?>\\[\\^?\\]?(?:(?>\\\\Q(?s:.*?)(?:\\\\E|$))|\\\\[^Q]|\\[:\\^?[a-z]+:\\]|(?!\\[:)[^\\]\\\\])*\\]))*?\\K(\\[\\^\\]?(?:(?>\\\\Q(?s:.*?)(?:\\\\E|$))|\\\\[^WQ]|\\[:\\^?[a-z]+:\\]|(?!\\[:)[^\\]\\\\])*\\\\W(?:(?>\\\\Q(?s:.*?)(?:\\\\E|$))|\\\\[^Q]|\\[:\\^?[a-z]+:\\]|(?!\\[:)[^\\]\\\\])*\\])\",\"(?:(?=[0-9A-Za-z_])$1)\"),\"\\G(?:[^\\\\]|(?>\\\\Q(?s:.*?)(?:\\\\E|$))|\\\\[^WQ])*\\K\\\\W\",\"\\P{Any}\")),_xlfn.LET(_xlpm._b,IF(ISERROR(FIND(\"\\d\",_xlpm._b)),_xlpm._b,_xlfn.REGEXREPLACE(_xlfn.REGEXREPLACE(_xlpm._b,\"\\G(?:[^\\\\\\[]|\\\\Q(?s:.*?)(?:\\\\E|$)|\\\\[^dQ]|(?>\\[(?:\\^?\\])?(?:\\\\.|\\[:\\^?[a-z]+:\\]|[^\\]\\\\])*\\]))*\\K\\\\d\",\"[0-9]\"),\"\\G(?:[^\\\\]|\\\\Q(?s:.*?)(?:\\\\E|$)|\\\\[^dQ])*\\K\\\\d\",\"0-9\")),_xlfn.LET(_xlpm._b,IF(ISERROR(FIND(\"\\D\",_xlpm._b)),_xlpm._b,_xlfn.REGEXREPLACE(_xlfn.REGEXREPLACE(_xlpm._b,\"\\G(?:[^\\\\\\[]|\\\\Q(?s:.*?)(?:\\\\E|$)|\\\\[^DQ]|(?>\\[(?:\\^?\\])?(?:\\\\.|\\[:\\^?[a-z]+:\\]|[^\\]\\\\])*\\]))*\\K\\\\D\",\"[\\x{0}-\\x{2f}\\x{3a}-\\x{10ffff}]\"),\"\\G(?:[^\\\\]|\\\\Q(?s:.*?)(?:\\\\E|$)|\\\\[^DQ])*\\K\\\\D\",\"\\x{0}-\\x{2f}\\x{3a}-\\x{10ffff}\")),_xlfn.LET(_xlpm._b,IF(ISERROR(FIND(\"\\s\",_xlpm._b)),_xlpm._b,_xlfn.REGEXREPLACE(_xlfn.REGEXREPLACE(_xlpm._b,\"\\G(?:[^\\\\\\[]|\\\\Q(?s:.*?)(?:\\\\E|$)|\\\\[^sQ]|(?>\\[(?:\\^?\\])?(?:\\\\.|\\[:\\^?[a-z]+:\\]|[^\\]\\\\])*\\]))*\\K\\\\s\",\"[\\x{9}-\\x{a}\\x{c}-\\x{d}\\x{20}]\"),\"\\G(?:[^\\\\]|\\\\Q(?s:.*?)(?:\\\\E|$)|\\\\[^sQ])*\\K\\\\s\",\"\\x{9}-\\x{a}\\x{c}-\\x{d}\\x{20}\")),_xlfn.LET(_xlpm._b,IF(ISERROR(FIND(\"\\S\",_xlpm._b)),_xlpm._b,_xlfn.REGEXREPLACE(_xlfn.REGEXREPLACE(_xlpm._b,\"\\G(?:[^\\\\\\[]|\\\\Q(?s:.*?)(?:\\\\E|$)|\\\\[^SQ]|(?>\\[(?:\\^?\\])?(?:\\\\.|\\[:\\^?[a-z]+:\\]|[^\\]\\\\])*\\]))*\\K\\\\S\",\"[\\x{0}-\\x{8}\\x{b}\\x{e}-\\x{1f}\\x{21}-\\x{10ffff}]\"),\"\\G(?:[^\\\\]|\\\\Q(?s:.*?)(?:\\\\E|$)|\\\\[^SQ])*\\K\\\\S\",\"\\x{0}-\\x{8}\\x{b}\\x{e}-\\x{1f}\\x{21}-\\x{10ffff}\")),_xlfn.LET(_xlpm._b,IF(ISERROR(FIND(\"\\b\",_xlpm._b))+ISERROR(FIND(\"\\B\",_xlpm._b))=2,_xlpm._b,_xlfn.REGEXREPLACE(_xlfn.REGEXREPLACE(_xlpm._b,\"\\G(?:[^\\\\\\[]|\\\\Q(?s:.*?)(?:\\\\E|$)|\\\\[^bQ]|(?>\\[(?:\\^?\\])?(?:\\\\.|\\[:\\^?[a-z]+:\\]|[^\\]\\\\])*\\]))*\\K\\\\b\",\"(?-i:(?<![A-Za-z0-9_])(?=[A-Za-z0-9_])|(?<=[A-Za-z0-9_])(?![A-Za-z0-9_]))\"),\"\\G(?:[^\\\\\\[]|\\\\Q(?s:.*?)(?:\\\\E|$)|\\\\[^BQ]|(?>\\[(?:\\^?\\])?(?:\\\\.|\\[:\\^?[a-z]+:\\]|[^\\]\\\\])*\\]))*\\K\\\\B\",\"(?-i:(?<=[A-Za-z0-9_])(?=[A-Za-z0-9_])|(?<![A-Za-z0-9_])(?![A-Za-z0-9_]))\")),_xlfn.LET(_xlpm._b,IF(ISERROR(FIND(\"\\v\",_xlpm._b))+ISERROR(FIND(\"\\V\",_xlpm._b))=2,_xlpm._b,IF(_xlfn.REGEXTEST(_xlpm._b,\"\\G(?:[^\\\\]|\\\\Q(?s:.*?)(?:\\\\E|$)|\\\\[^VQ])*\\K\\\\V\"),#VALUE!,_xlfn.REGEXREPLACE(_xlpm._b,\"\\G(?:[^\\\\]|\\\\Q(?s:.*?)(?:\\\\E|$)|\\\\[^vQ])*\\K\\\\v\",\"\\x{B}\"))),_xlfn.LET(_xlpm._ad,IF(ISNUMBER(_xlpm._a)+ISLOGICAL(_xlpm._a),#VALUE!,_xlpm._a),_xlfn.IFNA(_xlfn.REGEXEXTRACT(_xlpm._ad,_xlpm._b,2),_xlfn.REGEXEXTRACT(_xlpm._ad,_xlpm._b,0))))))))))))",
    ],
];

#[derive(Clone, Copy, PartialEq)]
pub(in crate::commands) enum Syntax {
    Editor,
    EditorDisplay,
    Csv,
    Ods,
    OdsRecompiledMicrosoft,
    Xlsx,
    EditorXlsx,
    XlsxImport,
    XlsxCode,
    XlsxGroup,
    EditorLegacyRegex,
    EditorPreviousRegex,
    EditorBoundaryRegex,
    EditorAsciiRegex,
    EditorClassRegex,
    EditorWordRegex,
    EditorSyntaxRegex,
    EditorOctalRegex,
    EditorCountRegex,
}

#[derive(Clone, Copy)]
enum Rule {
    None,
    If,
    Round,
    Week,
    Log,
    LogNorm,
    Euro,
    Poisson,
    Cumulative,
    Hypergeometric,
    Database,
    Accrint,
    Accrintm,
    Sort { numeric_column: bool },
}

struct Call {
    rule: Rule,
    name: (usize, usize),
    name_edit: Option<usize>,
    argument: usize,
    index: usize,
}

// Excel's international scanner includes the token after a quoted or Unicode
// document header, even when that token is a separator or parenthesis.
pub(in crate::commands) fn external_reference_end(source: &str) -> Option<usize> {
    let end = source.find(']').map_or(source.len(), |i| i + 1);
    if source[..end].is_ascii() && !source[..end].contains('\'') && !source[end..].starts_with('!')
    {
        return Some(
            1 + source[1..]
                .chars()
                .take_while(|c| c.is_alphanumeric() || matches!(c, '_' | '.' | '$' | ']' | '!'))
                .map(char::len_utf8)
                .sum::<usize>(),
        );
    }
    let mut end = source.find(']')? + 1;
    let Some(c) = source[end..]
        .chars()
        .next()
        .filter(|c| !c.is_ascii_whitespace())
    else {
        return Some(end);
    };
    end += c.len_utf8();
    if c == '\'' {
        loop {
            let Some(next) = source[end..].find('\'') else {
                return Some(source.len());
            };
            end += next + 1;
            if !source[end..].starts_with('\'') {
                break;
            }
            end += 1;
        }
    } else if c.is_alphanumeric() || matches!(c, '_' | '$' | '?' | '!') {
        end += source[end..]
            .chars()
            .take_while(|c| c.is_alphanumeric() || matches!(c, '_' | '$' | '.' | '?' | '!'))
            .map(char::len_utf8)
            .sum::<usize>();
    }
    Some(end)
}

pub(in crate::commands) fn argument_count(
    source: &str,
    mut in_array: bool,
    work: &mut usize,
) -> Option<usize> {
    let mut depth = 0usize;
    let mut commas = 0;
    let mut content = false;
    let mut quote = None;
    for c in source.trim_start().strip_prefix('(')?.chars() {
        *work = work.checked_sub(1)?;
        if let Some(quoted) = quote {
            if c == quoted {
                quote = None;
            }
            continue;
        }
        match c {
            ')' if depth == 0 => return Some(commas + usize::from(content)),
            ')' => depth -= 1,
            '(' => depth += 1,
            '{' => in_array = true,
            '}' => in_array = false,
            ',' if depth == 0 && !in_array => commas += 1,
            '\'' | '"' => quote = Some(c),
            _ => {}
        }
        content |= !c.is_whitespace();
    }
    Some(commas + usize::from(content))
}

// Inputs use comma argument separators. ODS formulas have already had their
// references, operators and function names translated to SpreadsheetML.
pub(in crate::commands) fn rewrite<'a>(
    source: &'a str,
    syntax: Syntax,
    // Ordered spans of compiled names and opaque bad-token tails.
    verbatim: &[std::ops::Range<usize>],
    work: &mut usize,
) -> Option<Cow<'a, str>> {
    let regex_version = match syntax {
        Syntax::EditorLegacyRegex => 0,
        Syntax::EditorPreviousRegex => 1,
        Syntax::EditorBoundaryRegex => 2,
        Syntax::EditorAsciiRegex => 3,
        Syntax::EditorClassRegex => 4,
        Syntax::EditorWordRegex => 5,
        Syntax::EditorSyntaxRegex => 6,
        Syntax::EditorOctalRegex => 7,
        Syntax::EditorCountRegex => 8,
        _ => 9,
    };
    let syntax = if regex_version < 9 {
        Syntax::Editor
    } else {
        syntax
    };
    *work = work.checked_sub(source.len())?;
    let locals = super::formulas::lexical_tokens(source, work)?.0;
    let mut stack = Vec::<Call>::new();
    let mut edits = Vec::<(usize, usize, Cow<'a, str>)>::new();
    let mut in_array = false;
    let mut brackets = 0usize;
    let mut quote = None;
    let mut word = None::<(usize, usize)>;
    let mut external_end = 0;
    let mut protected = verbatim.iter().peekable();
    for (i, c) in source.char_indices() {
        while protected.peek().is_some_and(|range| i >= range.end) {
            protected.next();
        }
        if protected.peek().is_some_and(|range| range.contains(&i)) {
            word = None;
            continue;
        }
        if i < external_end {
            continue;
        }
        if let Some(q) = quote {
            if c == q {
                quote = None;
            }
            continue;
        }
        if matches!(c, '\'' | '"') {
            quote = Some(c);
            word = None;
            continue;
        }
        if c == '#' && matches!(syntax, Syntax::Xlsx | Syntax::XlsxImport | Syntax::XlsxCode) {
            external_end = i + super::xlsx_import::error_token(&source[i..]).len();
            word = None;
            continue;
        }
        if c == '['
            && matches!(syntax, Syntax::Ods | Syntax::OdsRecompiledMicrosoft)
            && let Some(end) = external_reference_end(&source[i..])
        {
            external_end = i + end;
            word = None;
            continue;
        }
        if c == '[' {
            brackets += 1;
        } else if c == ']' {
            brackets = brackets.saturating_sub(1);
        }
        if brackets > 0 {
            continue;
        }
        if matches!(syntax, Syntax::Xlsx | Syntax::XlsxImport | Syntax::XlsxCode) {
            let question = word.is_some_and(|(start, _)| source[start..].starts_with('?'));
            if c == '?' || question && c == '!' {
                word = Some((if question { word.unwrap().0 } else { i }, i + 1));
                continue;
            }
        }
        if syntax == Syntax::OdsRecompiledMicrosoft
            && word.is_none()
            && (c.is_ascii_digit() || c == '.')
        {
            let (token, _) = super::number_token(&source[i..], true);
            external_end = i + token.len();
            if let Ok(number) = token.parse::<f64>() {
                let number = if number.is_infinite() {
                    f64::MAX
                } else if number.is_subnormal() {
                    0.
                } else {
                    number
                };
                let normalized = super::number_format::number(number, true);
                if normalized != token {
                    *work = work.checked_sub(
                        std::mem::size_of::<(usize, usize, Cow<'_, str>)>() + normalized.len(),
                    )?;
                    edits.push((i, external_end, Cow::Owned(normalized)));
                }
            }
            continue;
        }
        if c.is_alphanumeric() || matches!(c, '_' | '.' | '$') {
            word = Some((word.map_or(i, |(start, _)| start), i + c.len_utf8()));
            continue;
        }
        if c.is_whitespace()
            && (!matches!(syntax, Syntax::Xlsx | Syntax::XlsxImport | Syntax::XlsxCode)
                || c.is_ascii())
        {
            continue;
        }
        // Array separators do not count as function arguments, even inside
        // malformed calls. A closing brace ends the scanner's array state.
        if c == '{' {
            in_array = true;
        } else if c == '}' {
            in_array = false;
        } else if c == '(' {
            let mut range = word.unwrap_or((i, i));
            if locals
                .binary_search_by_key(&range.0, |&(start, _, _)| start)
                .is_ok()
            {
                // A local function can shadow a built-in name. Its spelling and
                // argument list must not receive built-in namespace/default rewrites.
                range = (i, i);
            }
            if matches!(syntax, Syntax::Xlsx | Syntax::XlsxImport | Syntax::XlsxCode)
                && super::coordinate(&source[range.0..range.1]).is_some()
                && super::function_names::imported(&source[range.0..range.1].to_ascii_uppercase())
                    .is_none()
            {
                break;
            }
            let name = super::collation::uppercase(&source[range.0..range.1], work)?;
            let imported = matches!(
                syntax,
                Syntax::Xlsx | Syntax::XlsxImport | Syntax::XlsxCode | Syntax::EditorDisplay
            )
            .then(|| super::function_names::imported(&name))
            .flatten();
            let canonical = match (syntax, name.as_str()) {
                (Syntax::Csv, "F.DIST") => "_XLFN.F.DIST",
                (Syntax::Ods | Syntax::OdsRecompiledMicrosoft, _)
                    if source[range.0..range.1] != name
                        && !super::function_names::imported(&name)
                            .is_some_and(|(_, excel)| source[range.0..range.1] == *excel) =>
                {
                    ""
                }
                _ => &name,
            };
            let rule = match canonical {
                "HYPGEOMDIST" if syntax == Syntax::Editor => Rule::Hypergeometric,
                // Unqualified editor calls accept Sheets' key/direction pairs.
                // Imported Excel and four-argument calls retain Excel's
                // numeric order and by-column semantics.
                "SORT" if syntax == Syntax::Editor => Rule::Sort {
                    numeric_column: false,
                },
                _ if matches!(syntax, Syntax::Editor | Syntax::EditorDisplay) => Rule::None,
                "WEEKNUM"
                    if matches!(syntax, Syntax::Xlsx | Syntax::XlsxImport | Syntax::XlsxCode) =>
                {
                    Rule::Week
                }
                _ if matches!(syntax, Syntax::XlsxImport | Syntax::XlsxCode) => Rule::None,
                "IF" => Rule::If,
                "ROUND" | "ROUNDUP" | "ROUNDDOWN" => Rule::Round,
                "LOGINV" => Rule::Log,
                "LOGNORMDIST" => Rule::LogNorm,
                "EUROCONVERT" => Rule::Euro,
                "POISSON" => Rule::Poisson,
                "GAMMADIST" | "NORMDIST" => Rule::Cumulative,
                "_XLFN.F.DIST" if syntax != Syntax::Csv || name == "F.DIST" => Rule::Cumulative,
                "HYPGEOMDIST" => Rule::Hypergeometric,
                "DCOUNT" | "DCOUNTA" => Rule::Database,
                "ACCRINT" => Rule::Accrint,
                "ACCRINTM" => Rule::Accrintm,
                _ => Rule::None,
            };
            let export_name = if syntax == Syntax::Editor {
                match name.as_str() {
                    // Sheets joins ranges in row order. Excel's modern CONCAT
                    // has that contract; imported legacy CONCATENATE stays intact.
                    "CONCATENATE"
                        if (1..=255).contains(&argument_count(&source[i..], in_array, work)?) =>
                    {
                        Some("_xlfn.CONCAT")
                    }
                    // An incomplete legacy call may be closed by the editor
                    // afterward. Keep its four-argument Excel spelling until
                    // the closing parenthesis adds the modern default below.
                    "HYPGEOMDIST" if argument_count(&source[i..], in_array, work)? == 4 => {
                        Some("HYPGEOMDIST")
                    }
                    // Sheets regex inputs are text; blanks and source errors
                    // retain their meaning. Bind once and check each array item.
                    // Explicit Excel calls/modes keep their numeric coercion.
                    "REGEXMATCH" if argument_count(&source[i..], in_array, work)? == 2 => {
                        Some(SHEETS_REGEX[0][regex_version])
                    }
                    "REGEXREPLACE" if argument_count(&source[i..], in_array, work)? == 3 => {
                        Some(SHEETS_REGEX[1][regex_version])
                    }
                    // Sheets returns all captures by default, or the whole match
                    // when there are no groups. Explicit Excel calls/modes retain
                    // Excel semantics. Bind arguments once, outside private scope;
                    // IFNA preserves invalid patterns and unsupported nested arrays.
                    "REGEXEXTRACT" if argument_count(&source[i..], in_array, work)? == 2 => {
                        Some(SHEETS_REGEX[2][regex_version])
                    }
                    "FLOOR" => Some("FLOOR"),
                    "CEILING" | "ECMA.CEILING" => Some("CEILING"),
                    "SKEW.P" => Some("_xlfn.SKEW.P"),
                    "FORECAST.ETS" => Some("_xlfn.FORECAST.ETS"),
                    "FORECAST.ETS.CONFINT" => Some("_xlfn.FORECAST.ETS.CONFINT"),
                    "FORECAST.ETS.STAT" => Some("_xlfn.FORECAST.ETS.STAT"),
                    "FORMULATEXT" => Some("_xlfn.FORMULATEXT"),
                    _ => super::function_names::editor_complex(&name)
                        .or_else(|| super::function_names::imported(&name))
                        .map(|(_, excel)| excel)
                        .or_else(|| super::function_names::name(&name, true)),
                }
            } else if syntax == Syntax::EditorDisplay {
                imported.map(|(_, excel)| {
                    let name = excel.strip_prefix("_xlfn.").unwrap_or(excel);
                    name.strip_prefix("_xlws.").unwrap_or(name)
                })
            } else {
                imported.map(|(ui, excel)| {
                    if syntax == Syntax::XlsxImport
                        || syntax == Syntax::XlsxCode && ui == "HYPGEOMDIST"
                    {
                        ui
                    } else {
                        excel
                    }
                })
            };
            // Imported names can already use SpreadsheetML namespaces. A prefix
            // alone does not make an unknown function (such as _xlfn.ROUND) valid.
            // Preserve the existing imported Gnumeric extensions, which the
            // evaluator supports separately from Calc's built-in catalog.
            let known = if matches!(syntax, Syntax::Ods | Syntax::OdsRecompiledMicrosoft) {
                // The ODS parser has already resolved identities and preserved
                // coordinate tokens followed by parentheses for error export.
                true
            } else if matches!(syntax, Syntax::Xlsx | Syntax::XlsxImport | Syntax::XlsxCode) {
                imported.is_some()
            } else {
                super::function_names::name(&name, true).is_some()
                    || matches!(name.as_str(), "COLUMNNUMBER" | "ARRAY" | "FLIP")
                    || super::function_names::imported(&name).is_some()
                    || [
                        "COM.MICROSOFT.",
                        "ORG.OPENOFFICE.",
                        "ORG.LIBREOFFICE.",
                        "LEGACY.",
                    ]
                    .iter()
                    .any(|prefix| {
                        name.strip_prefix(prefix)
                            .is_some_and(|name| super::function_names::name(name, true).is_some())
                    })
            };
            let first_edit = edits.len();
            if !matches!(syntax, Syntax::Csv | Syntax::Editor | Syntax::EditorDisplay)
                && export_name.is_none()
                && !known
                && range.0 != range.1
            {
                *work = work.checked_sub(
                    (range.1 - range.0)
                        .checked_mul(3)?
                        .checked_add(std::mem::size_of::<(usize, usize, Cow<'_, str>)>())?,
                )?;
                edits.push((
                    range.0,
                    range.1,
                    Cow::Owned(super::function_names::unknown(&source[range.0..range.1])),
                ));
            }
            let name_end = if imported.is_some() && syntax != Syntax::XlsxCode {
                i
            } else {
                range.1
            };
            if let Some(name) = export_name
                && source[range.0..name_end] != *name
            {
                *work = work.checked_sub(
                    std::mem::size_of::<(usize, usize, Cow<'_, str>)>() + name.len(),
                )?;
                edits.push((range.0, name_end, Cow::Owned(name.to_owned())));
            }
            *work = work.checked_sub(std::mem::size_of::<Call>())?;
            stack.push(Call {
                rule,
                name: range,
                name_edit: (edits.len() > first_edit).then_some(first_edit),
                argument: i + 1,
                index: 0,
            });
        } else if c == ')' || c == ',' && !in_array && syntax != Syntax::OdsRecompiledMicrosoft {
            if let Some(call) = stack.last_mut() {
                let argument = &source[call.argument..i];
                let whitespace = |c: char| {
                    c.is_whitespace()
                        && (!matches!(syntax, Syntax::Xlsx | Syntax::XlsxImport | Syntax::XlsxCode)
                            || c.is_ascii())
                };
                let trimmed_start = argument.trim_start_matches(whitespace);
                let trimmed = trimmed_start.trim_end_matches(whitespace);
                let replacement = match call.rule {
                    Rule::Accrint if call.index == 4 && trimmed.is_empty() => Some("1000"),
                    Rule::Accrintm if call.index == 3 && trimmed.is_empty() => Some("1000"),
                    Rule::Database
                        if call.index == 1
                            && c == ','
                            && !trimmed.starts_with(['+', '-'])
                            && trimmed.parse::<f64>() == Ok(0.) =>
                    {
                        Some("")
                    }
                    _ => None,
                };
                if let Some(text) = replacement {
                    *work = work.checked_sub(
                        std::mem::size_of::<(usize, usize, Cow<'_, str>)>() + text.len(),
                    )?;
                    let start = call.argument + argument.len() - trimmed_start.len();
                    let end = start + trimmed.len();
                    edits.push((start, end, Cow::Borrowed(text)));
                }
                if let Rule::Sort { numeric_column } = &mut call.rule {
                    if call.index == 1 {
                        *numeric_column = trimmed.is_empty() || trimmed.parse::<f64>().is_ok();
                    }
                    if c == ')' {
                        sort_call(source, call, i, &mut edits, work)?;
                    }
                }
                if c == ')' {
                    let suffix = match call.rule {
                        Rule::If if call.index == 0 => ",TRUE()",
                        Rule::Round if call.index == 0 => ",0",
                        Rule::Week if call.index == 0 => ",1",
                        Rule::Log | Rule::LogNorm if call.index == 0 => ",0,1",
                        Rule::Log | Rule::LogNorm if call.index == 1 => ",1",
                        Rule::Euro if call.index == 2 => ",0",
                        Rule::Poisson if call.index == 1 => ",1",
                        Rule::Cumulative if call.index == 2 => ",1",
                        Rule::Hypergeometric if call.index == 3 => ",0",
                        _ => "",
                    };
                    if !suffix.is_empty() {
                        *work = work.checked_sub(
                            std::mem::size_of::<(usize, usize, Cow<'_, str>)>() + suffix.len(),
                        )?;
                        edits.push((i, i, Cow::Borrowed(suffix)));
                    }
                    let name = match call.rule {
                        Rule::LogNorm if call.index == 3 && syntax != Syntax::Csv => {
                            Some("_xlfn.LOGNORM.DIST")
                        }
                        Rule::Hypergeometric if syntax != Syntax::Csv => Some("_xlfn.HYPGEOM.DIST"),
                        _ => None,
                    };
                    if let Some(name) = name {
                        *work = work.checked_sub(
                            std::mem::size_of::<(usize, usize, Cow<'_, str>)>() + name.len(),
                        )?;
                        if let Some(index) = call.name_edit {
                            edits[index].2 = Cow::Borrowed(name);
                        } else {
                            edits.push((call.name.0, call.name.1, Cow::Borrowed(name)));
                        }
                    }
                } else {
                    call.index += 1;
                    call.argument = i + 1;
                }
            }
            if c == ')' {
                stack.pop();
            }
        }
        word = None;
    }
    // The editor may supply one missing final parenthesis after normalization.
    // Normalize that last argument too, without repairing its source syntax.
    if let [call] = stack.as_slice()
        && matches!(call.rule, Rule::Sort { .. })
    {
        sort_call(source, call, source.len(), &mut edits, work)?;
    }
    if edits.is_empty() {
        return Some(Cow::Borrowed(source));
    }
    // Namespace rewrites and Sheets wrappers introduce function calls that an
    // authored local could capture (for example IF in SORT, or _xlfn.IFNA in
    // REGEXEXTRACT). Rename only bound authored tokens, leaving inserted calls
    // and the original scope structure intact.
    if !locals.is_empty() {
        let mut generated = std::collections::BTreeSet::new();
        for (_, _, text) in &edits {
            *work = work.checked_sub(text.len().checked_mul(8)?)?;
            let mut start = None;
            for (i, c) in text
                .char_indices()
                .chain(std::iter::once((text.len(), '(')))
            {
                if c.is_alphanumeric() || matches!(c, '_' | '.' | '\\') {
                    start.get_or_insert(i);
                } else if !c.is_whitespace() {
                    if c == '('
                        && let Some(start) = start
                    {
                        let name = text[start..i].trim_end();
                        *work = work.checked_sub(name.len().checked_mul(4)?.checked_add(64)?)?;
                        generated.insert(super::case_fold::sheet_key(name));
                    }
                    start = None;
                }
            }
        }
        let mut aliases: Vec<(String, String)> = Vec::new();
        let mut folded_source = None;
        let mut suffix = 0usize;
        for (start, length, _) in locals {
            let raw = &source[start..start + length];
            let bracketed = raw.starts_with('[') && raw.ends_with(']');
            let token = if bracketed {
                &raw[1..raw.len() - 1]
            } else {
                raw
            };
            let prefix = usize::from(token.get(..6).is_some_and(|prefix| {
                prefix.eq_ignore_ascii_case("_xlpm.") || prefix.eq_ignore_ascii_case("_xlop.")
            })) * 6;
            *work = work.checked_sub(token.len().checked_mul(4)?)?;
            let key = super::case_fold::sheet_key(&token[prefix..]);
            if !generated.contains(&key) {
                continue;
            }
            let alias = if let Some((_, alias)) = aliases.iter().find(|(name, _)| name == &key) {
                alias.clone()
            } else {
                if folded_source.is_none() {
                    *work = work.checked_sub(source.len().checked_mul(4)?)?;
                    folded_source = Some(super::case_fold::sheet_key(source));
                }
                let folded = folded_source.as_ref()?;
                let alias = loop {
                    *work = work.checked_sub(folded.len().checked_add(32)?)?;
                    // Dots are valid in LET names but invalid in LAMBDA
                    // parameters. Keep that distinction instead of repairing
                    // an invalid declaration as a side effect of normalization.
                    let candidate =
                        format!("_FN_{suffix}{}", if key.contains('.') { ".N" } else { "" });
                    suffix += 1;
                    if !folded.contains(&candidate) {
                        break candidate;
                    }
                };
                aliases.push((key, alias.clone()));
                alias
            };
            // Retain optional-parameter brackets and _xlop./_xlpm. prefixes;
            // a prefixed LET declaration is still an ordinary LET binding.
            let from = start + usize::from(bracketed) + prefix;
            let to = start + length - usize::from(bracketed);
            *work = work.checked_sub(alias.len().checked_add(64)?)?;
            edits.push((from, to, Cow::Owned(alias)));
        }
    }
    *work = work.checked_sub(edits.len().checked_mul(edits.len().ilog2() as usize + 1)?)?;
    edits.sort_by_key(|(start, end, _)| (*start, *end));
    let len = edits
        .iter()
        .try_fold(source.len(), |len, (start, end, text)| {
            len.checked_sub(end - start)?.checked_add(text.len())
        })?;
    *work = work.checked_sub(len)?;
    let mut output = String::with_capacity(len);
    let mut last = 0;
    for (start, end, text) in edits {
        output.push_str(source.get(last..start)?);
        output.push_str(&text);
        last = end;
    }
    output.push_str(&source[last..]);
    Some(Cow::Owned(output))
}

// Keep Excel's four-argument form. Sheets' additional keys become SORTBY keys;
// scalar keys select a column and vectors must match the source's row count.
// Arguments are outside the generated LAMBDA's scope, so authored variables
// cannot be captured by its private parameter names. Each argument runs once.
fn sort_call<'a>(
    source: &'a str,
    call: &Call,
    end: usize,
    edits: &mut Vec<(usize, usize, Cow<'a, str>)>,
    work: &mut usize,
) -> Option<()> {
    if call.index < 2 || !call.index.is_multiple_of(2) {
        return Some(());
    }
    if call.index == 2
        && matches!(
            call.rule,
            Rule::Sort {
                numeric_column: true
            }
        )
    {
        return sort_direction(source, call.argument, end, edits, work);
    }
    let pairs = call.index / 2;
    // Bound generated text and temporary formatting before allocating either.
    *work = work.checked_sub(pairs.checked_mul(2048)?)?;
    let data = "_xlpm._sort_data";
    let mut formula = format!("_xlfn.LAMBDA({data}");
    for pair in 0..pairs {
        formula.push_str(&format!(
            ",_xlpm._sort_key{pair},_xlpm._sort_direction{pair}"
        ));
    }
    formula.push(',');
    if pairs > 1 {
        formula.push_str(&format!("_xlfn.SORTBY({data}"));
    }
    for pair in 0..pairs {
        let key = format!("_xlpm._sort_key{pair}");
        let direction = format!("_xlpm._sort_direction{pair}");
        let order = format!("IF(ISLOGICAL({direction}),IF({direction},1,-1),{direction})");
        // A one-cell reference/array is still an external key for one row.
        let scalar = format!(
            "AND(ROWS({key})=1,COLUMNS({key})=1,OR(ROWS({data})<>1,AND(NOT(ISREF({key})),TYPE({key})<>64)))"
        );
        let vector = format!("IF(AND(COLUMNS({key})=1,ROWS({key})=ROWS({data})),{key},#VALUE!)");
        if pairs == 1 {
            formula.push_str(&format!(
                "IF({scalar},_xlfn._xlws.SORT({data},{key},{order}),_xlfn.SORTBY({data},{vector},{order}))"
            ));
            // An omitted Excel order defaults to ascending, whereas a supplied
            // zero remains invalid. Preserve the distinction before binding it.
            if source[call.argument..end].trim().is_empty() {
                edits.push((call.argument, end, Cow::Borrowed("1")));
            }
        } else {
            let column = format!(
                "INDEX({data},0,IF(ISERROR({key}),{key},IFERROR(IF(AND(TRUNC({key})>=1,TRUNC({key})<=COLUMNS({data})),TRUNC({key}),#VALUE!),#VALUE!)))"
            );
            formula.push_str(&format!(",IF({scalar},{column},{vector}),{order}"));
        }
    }
    if pairs > 1 {
        formula.push(')');
    }
    formula.push(')');
    if let Some(index) = call.name_edit {
        edits[index].2 = Cow::Owned(formula);
    } else {
        edits.push((call.name.0, call.name.1, Cow::Owned(formula)));
    }
    Some(())
}

// Evaluate a direction expression once. LET's value is outside the new local's
// scope, so an enclosing variable with the same name keeps its meaning.
fn sort_direction<'a>(
    source: &'a str,
    start: usize,
    end: usize,
    edits: &mut Vec<(usize, usize, Cow<'a, str>)>,
    work: &mut usize,
) -> Option<()> {
    let argument = source[start..end].trim();
    if argument.is_empty() || argument.parse::<f64>().is_ok() {
        return Some(());
    }
    let literal = if argument.eq_ignore_ascii_case("FALSE") {
        Some("-1")
    } else if argument.eq_ignore_ascii_case("TRUE") {
        Some("1")
    } else {
        None
    };
    if let Some(number) = literal {
        *work =
            work.checked_sub(std::mem::size_of::<(usize, usize, Cow<'_, str>)>() + number.len())?;
        edits.push((start, end, Cow::Borrowed(number)));
    } else {
        let prefix = "_xlfn.LET(_xlpm._sort_order,";
        let suffix =
            ",IF(ISLOGICAL(_xlpm._sort_order),IF(_xlpm._sort_order,1,-1),_xlpm._sort_order))";
        *work = work.checked_sub(
            2 * std::mem::size_of::<(usize, usize, Cow<'_, str>)>() + prefix.len() + suffix.len(),
        )?;
        edits.push((start, start, Cow::Borrowed(prefix)));
        edits.push((end, end, Cow::Borrowed(suffix)));
    }
    Some(())
}

// Upgrade only code which exactly reproduces a saved authored formula under
// the previous Sheets helpers. Imported Excel calls and unrelated display
// strings keep their own semantics.
pub(super) fn upgrade_regex(
    source: &str,
    display: &str,
    work: &mut usize,
) -> Option<Option<String>> {
    *work = work.checked_sub(source.len().checked_mul(3)?)?;
    if !SHEETS_REGEX
        .iter()
        .any(|versions| versions[..9].iter().any(|old| source.contains(old)))
    {
        return Some(None);
    }
    let arrays = super::editor_arrays::rewrite(display, work)?;
    for syntax in [
        Syntax::EditorLegacyRegex,
        Syntax::EditorPreviousRegex,
        Syntax::EditorBoundaryRegex,
        Syntax::EditorAsciiRegex,
        Syntax::EditorClassRegex,
        Syntax::EditorWordRegex,
        Syntax::EditorSyntaxRegex,
        Syntax::EditorOctalRegex,
        Syntax::EditorCountRegex,
    ] {
        if rewrite(&arrays, syntax, &[], work)? == source {
            return Some(Some(
                rewrite(&arrays, Syntax::Editor, &[], work)?.into_owned(),
            ));
        }
    }
    Some(None)
}
