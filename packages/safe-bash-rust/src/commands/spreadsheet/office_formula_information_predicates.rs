// Google Sheets information predicates, adapted from Univer a7479314
// information/{isdate,isemail,isurl} (Apache-2.0, LICENSE.Univer).
use super::{Calculation, Coord, Expr, FormatKind, Value, lookup};

impl Calculation<'_> {
    pub(super) fn information_predicate(
        &mut self,
        name: &str,
        args: &[Expr],
        pos: Coord,
        depth: usize,
    ) -> Option<Value> {
        if args.len() != 1 {
            return Some(Value::Error("#ERROR!"));
        }
        let value = self.eval(&args[0], pos, depth + 1, true)?;
        if !self.sheets_array && lookup::dimensions(&value) != (1, 1)
            || matches!(&value, Value::Range(a, b) if a.0 != b.0)
        {
            return Some(Value::Error("#VALUE!"));
        }
        let origin = match &value {
            Value::Single(p) => Some(*p),
            Value::Range(a, b) => Some((a.0, a.1.min(b.1), a.2.min(b.2))),
            _ => None,
        };
        let common_format = self.result_format.take().map(|format| format.kind);
        let (mut rows, formats) = match value {
            Value::Matrix(rows, formats) => (rows, formats),
            value @ Value::Range(..) => (self.matrix(value, depth + 1)?, Default::default()),
            value => (
                vec![vec![self.scalar(value, pos, depth + 1)?]],
                Default::default(),
            ),
        };
        for (r, row) in rows.iter_mut().enumerate() {
            for (c, value) in row.iter_mut().enumerate() {
                self.tick(depth)?;
                let coord = origin.map(|(sheet, top, left)| (sheet, top + r, left + c));
                let kind = formats
                    .get(&(r, c))
                    .map(|(_, kind)| *kind)
                    .or_else(|| {
                        coord
                            .and_then(|p| self.spill_formats.get(&p))
                            .map(|(_, kind)| *kind)
                    })
                    .or_else(|| {
                        coord
                            .and_then(|p| self.formats.get(&p))
                            .map(|format| format.kind)
                    })
                    .or(common_format);
                *value = self.information_predicate_value(
                    name,
                    std::mem::replace(value, Value::Blank),
                    kind,
                )?;
            }
        }
        self.result_format = None;
        if rows.len() == 1 && rows[0].len() == 1 {
            rows.pop()?.pop()
        } else {
            Some(Value::Matrix(rows, Default::default()))
        }
    }

    fn information_predicate_value(
        &mut self,
        name: &str,
        value: Value,
        kind: Option<FormatKind>,
    ) -> Option<Value> {
        if matches!(value, Value::Error(_) | Value::LiteralError(_)) {
            return Some(value);
        }
        if name == "ISDATE" && matches!(value, Value::Number(_)) {
            return Some(Value::Bool(matches!(
                kind,
                Some(
                    FormatKind::Date
                        | FormatKind::Time
                        | FormatKind::DateTime
                        | FormatKind::Duration
                )
            )));
        }
        let (Value::Text(text) | Value::UninternedText(text)) = value else {
            return Some(Value::Bool(false));
        };
        self.work = self.work.checked_sub(text.len().checked_mul(2)?)?;
        let result = match name {
            "ISEMAIL" => email(&text),
            "ISURL" => url(&text),
            _ => self.is_date_text(&text)?,
        };
        Some(Value::Bool(result))
    }

    fn is_date_text(&mut self, text: &str) -> Option<bool> {
        let mut parts = text.trim().split(['/', '-', ' ']).filter(|s| !s.is_empty());
        let (a, b, c, d) = (parts.next(), parts.next(), parts.next(), parts.next());
        // ISDATE uses month-first numeric dates, even though DATEVALUE also
        // accepts unambiguous day-first input for imported Excel workbooks.
        if let (Some(a), Some(b), Some(_)) = (a, b, c)
            && a.len() <= 2
            && a.parse::<u32>().is_ok_and(|n| n > 12)
            && b.bytes().all(|c| c.is_ascii_digit())
        {
            return Some(false);
        }
        if let Some((serial, _)) = super::date_text::parse(text, self.book.date1904) {
            return Some(serial >= 0);
        }
        if text.len() > 128 {
            return Some(false);
        }
        self.work = self.work.checked_sub(1024)?;
        // Google's documented ISDATE("1969-20-07") example accepts a
        // year/day/month spelling when the middle component cannot be a month.
        if let (Some(year), Some(day), Some(month), None) = (a, b, c, d)
            && year.len() == 4
            && year.bytes().all(|c| c.is_ascii_digit())
            && day.parse::<u32>().is_ok_and(|n| n > 12)
            && month.parse::<u32>().is_ok_and(|n| (1..=12).contains(&n))
        {
            return Some(
                super::date_text::parse(&format!("{year}-{month}-{day}"), self.book.date1904)
                    .is_some_and(|(serial, _)| serial >= 0),
            );
        }
        let (Some(month), Some(day), None) = (a, b, c) else {
            return Some(false);
        };
        if month.bytes().all(|c| c.is_ascii_digit()) && month.parse::<u32>().is_ok_and(|n| n > 12) {
            return Some(false);
        }
        // A leap-year probe rejects invalid syntax without reading the clock.
        // Valid yearless dates, including Feb 29, depend on the current year.
        if super::date_text::parse(&format!("{month}-{day}-2000"), self.book.date1904).is_none() {
            return Some(false);
        }
        let serial = super::clock::serial(self.now_ms, self.book.date1904)?;
        let year = super::date_difference::calendar(serial.floor() as i64, self.book.date1904).0;
        Some(
            super::date_text::parse(&format!("{month}-{day}-{year}"), self.book.date1904)
                .is_some_and(|(serial, _)| serial >= 0),
        )
    }
}

// Syntax checks only: no DNS/network access or stale top-level-domain list.
fn domain(host: &str) -> bool {
    host.len() <= 253
        && host.contains('.')
        && host.rsplit('.').next().is_some_and(|suffix| {
            suffix.len() >= 2 && suffix.bytes().all(|c| c.is_ascii_alphabetic())
        })
        && host.split('.').all(|label| {
            !label.is_empty()
                && label.len() <= 63
                && !label.starts_with('-')
                && !label.ends_with('-')
                && label
                    .bytes()
                    .all(|c| c.is_ascii_alphanumeric() || c == b'-')
        })
}
fn email(text: &str) -> bool {
    if text.len() > 254 {
        return false;
    }
    let Some((local, host)) = text.split_once('@') else {
        return false;
    };
    !local.is_empty()
        && local.len() <= 64
        && !local.starts_with('.')
        && !local.ends_with('.')
        && !local.contains("..")
        && local
            .bytes()
            .all(|c| c.is_ascii_alphanumeric() || b".!#$%&'*+-/=?^_`{|}~".contains(&c))
        && domain(host)
}
fn url(text: &str) -> bool {
    let text = text.trim();
    if text.is_empty()
        || text.len() > 1000
        || text
            .chars()
            .any(|c| c.is_whitespace() || c.is_control() || matches!(c, '\\' | '<' | '>' | '"'))
    {
        return false;
    }
    let lower = text.to_ascii_lowercase();
    if lower.starts_with("mailto:") {
        return email(text[7..].split('?').next().unwrap_or(""));
    }
    if lower.starts_with("news:") {
        return text.len() > 5
            && text[5..]
                .bytes()
                .all(|c| c.is_ascii_alphanumeric() || b"._-@".contains(&c));
    }
    if lower.starts_with("aim:") {
        return text.len() > 4;
    }
    let (rest, explicit) = if let Some((scheme, _)) = lower.split_once("://") {
        if !matches!(
            scheme,
            "http" | "https" | "ftp" | "ftps" | "sftp" | "gopher" | "telnet" | "ssh" | "nfs"
        ) {
            return false;
        }
        (&text[scheme.len() + 3..], true)
    } else {
        (text, false)
    };
    let authority = rest.split(['/', '?', '#']).next().unwrap_or("");
    let authority = match authority.rsplit_once('@') {
        Some((credentials, host))
            if explicit && !credentials.is_empty() && !credentials.contains('@') =>
        {
            host
        }
        Some(_) => return false,
        None => authority,
    };
    let (host, port) = if authority.starts_with('[') {
        let Some(end) = authority.find(']') else {
            return false;
        };
        if !explicit || authority[1..end].parse::<std::net::Ipv6Addr>().is_err() {
            return false;
        }
        (&authority[..=end], &authority[end + 1..])
    } else {
        authority
            .find(':')
            .map_or((authority, ""), |at| (&authority[..at], &authority[at..]))
    };
    if !port.is_empty()
        && !port.strip_prefix(':').is_some_and(|port| {
            !port.is_empty()
                && port.bytes().all(|c| c.is_ascii_digit())
                && port.parse::<u16>().is_ok_and(|port| port > 0)
        })
    {
        return false;
    }
    domain(host)
        || explicit
            && (host.eq_ignore_ascii_case("localhost")
                || host.parse::<std::net::Ipv4Addr>().is_ok()
                || host.starts_with('['))
}
