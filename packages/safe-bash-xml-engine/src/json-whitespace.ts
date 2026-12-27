// Python str.isspace(): Unicode White_Space plus the four information separators.
// In particular, U+0085 is whitespace and U+FEFF is content, unlike JS trim().
export const jsonWhitespace = /[\u0009-\u000d\u001c-\u0020\u0085\u00a0\u1680\u2000-\u200a\u2028\u2029\u202f\u205f\u3000]/u;
