use super::{
    append_date_format, date_output::DateOutput, format_date_offset, parse_date_spec_full,
    parse_epoch_ns, parse_tz_spec,
};

pub(super) fn parse(
    spec: &str,
    tz_env: Option<&str>,
    now: (i64, u32),
    utc: bool,
    out: &mut DateOutput<'_>,
) -> Result<(i64, u32), String> {
    out.budget.check_cancelled()?;
    let result = parse_date_spec_full(spec, tz_env, now);
    let (sec, ns) = match result {
        Ok(instant) => instant,
        Err(error) => {
            out.append(&["date: error: parsing failed\n"])?;
            return Err(error);
        }
    };
    if parse_epoch_ns(spec.trim()).is_some() {
        out.append(&[
            "date: parsed number of seconds part: number of seconds: ",
            &sec.to_string(),
            "\ndate: input timezone: '@timespec' - always UTC\n",
        ])?;
    } else {
        // Keep the original expression: relative terms and explicit input zones
        // are resolved by the parser, independently of the output timezone.
        out.append(&["date: parsed date/time: '", spec, "'\n"])?;
    }
    if utc {
        out.append(&["date: timezone: Universal Time\n"])?;
    } else if let Some(zone) = tz_env {
        out.append(&["date: timezone: TZ=\"", zone, "\" environment value\n"])?;
    } else {
        out.append(&["date: timezone: UTC (virtual default)\n"])?;
    }
    out.append(&[&format!("date: final: {sec}.{ns:09} (epoch-seconds)\n")])?;
    append_date_format("date: final: (Y-M-D) %F %T (UTC)", sec, ns, 0, "UTC", out)?;
    let offset = parse_tz_spec(tz_env, utc, sec).0;
    let (zone, _) = format_date_offset(offset, 3);
    append_date_format(
        &format!("date: final: (Y-M-D) %F %T (UTC{zone})"),
        sec,
        ns,
        offset,
        "",
        out,
    )?;
    Ok((sec, ns))
}
