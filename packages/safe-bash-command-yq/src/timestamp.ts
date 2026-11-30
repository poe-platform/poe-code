// The four Go time layouts used by go-yaml: date, space-separated local
// time, and T/t-separated time with a zone. Calendar validity is significant.
export function isTimestamp(text: string): boolean {
  let at = 0;
  const digits = (min: number, max: number): number => {
    const start = at;
    let value = 0;
    while (at < text.length && at - start < max && text[at]! >= "0" && text[at]! <= "9") {
      value = value * 10 + text.charCodeAt(at++) - 48;
    }
    return at - start >= min ? value : -1;
  };
  const take = (char: string): boolean => {
    if (text[at] !== char) return false;
    at++;
    return true;
  };
  const year = digits(4, 4);
  if (year < 0 || !take("-")) return false;
  const month = digits(1, 2);
  if (month < 1 || month > 12 || !take("-")) return false;
  const day = digits(1, 2);
  const leap = year % 4 === 0 && (year % 100 !== 0 || year % 400 === 0);
  const days = [31, leap ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];
  if (day < 1 || day > days[month - 1]!) return false;
  if (at === text.length) return true;
  const zoned = take("T") || take("t");
  if (!zoned) {
    if (!take(" ")) return false;
    while (take(" ")) { /* Go's space layout accepts repeated spaces. */ }
  }
  const hour = digits(1, 2);
  if (hour < 0 || hour > 23 || !take(":")) return false;
  const minute = digits(1, 2);
  if (minute < 0 || minute > 59 || !take(":")) return false;
  const second = digits(1, 2);
  if (second < 0 || second > 59) return false;
  if (take(".") || take(",")) {
    const start = at;
    while (text[at] !== undefined && text[at]! >= "0" && text[at]! <= "9") at++;
    if (at === start) return false;
  }
  if (zoned && !take("Z")) {
    if (!take("+") && !take("-")) return false;
    const hours = digits(2, 2);
    if (hours < 0 || hours > 24 || !take(":")) return false;
    const minutes = digits(2, 2);
    if (minutes < 0 || minutes > 60) return false;
  }
  return at === text.length;
}
