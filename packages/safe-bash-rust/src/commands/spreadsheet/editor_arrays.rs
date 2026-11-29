use std::borrow::Cow;

// A single expression in a Google array evaluates as an array, even when it
// denotes a reference or an error. CHOOSE with an array selector provides
// those value semantics in Excel too, evaluating the expression only once.
// Only user entry calls this: imported Excel array constants remain strict.
// Multiple blocks require shape validation and are deliberately left intact.
pub(super) fn single_arrays<'a>(source: &'a str, work: &mut usize) -> Option<Cow<'a, str>> {
    if !source.contains('{') {
        return Some(Cow::Borrowed(source));
    }
    *work = work.checked_sub(source.len().checked_mul(2)?)?;
    // Rename only authored CHOOSE locals before inserting calls to the built-in.
    // The AST walker distinguishes their declarations/references from text,
    // worksheet names and unrelated functions, including shadowed scopes.
    let tokens = super::formulas::lexical_tokens(source, work)?.0;
    let mut renamed = Cow::Borrowed(source);
    let mut local = "_array_choose".to_owned();
    let lowercase = source.to_ascii_lowercase();
    while lowercase.contains(&local) {
        *work = work.checked_sub(source.len() + local.len() + 1)?;
        local.push('_');
    }
    for (start, length) in tokens.into_iter().rev() {
        let raw = &source[start..start + length];
        let token = raw.trim_start_matches('[').trim_end_matches(']');
        let token = if token
            .get(..6)
            .is_some_and(|p| p.eq_ignore_ascii_case("_xlpm.") || p.eq_ignore_ascii_case("_xlop."))
        {
            &token[6..]
        } else {
            token
        };
        if token.eq_ignore_ascii_case("CHOOSE") {
            *work = work.checked_sub(source.len() + local.len())?;
            let offset = start + raw.len() - token.len() - usize::from(raw.ends_with(']'));
            renamed
                .to_mut()
                .replace_range(offset..offset + token.len(), &local);
        }
    }
    let mut output = String::with_capacity(renamed.len());
    let mut frames = Vec::new();
    let mut parentheses = 0i64;
    let mut brackets = 0usize;
    let mut escaped = false;
    let mut quote = None;
    let mut changed = false;
    for c in renamed.chars() {
        output.push(c);
        if let Some(delimiter) = quote {
            if c == delimiter {
                quote = None;
            }
            continue;
        }
        if brackets > 0 {
            if escaped {
                escaped = false;
            } else {
                match c {
                    '\'' => escaped = true,
                    '[' => brackets += 1,
                    ']' => brackets -= 1,
                    _ => {}
                }
            }
            continue;
        }
        match c {
            '"' | '\'' => quote = Some(c),
            '[' => brackets += 1,
            '(' => parentheses += 1,
            ')' => parentheses -= 1,
            '{' => {
                if frames.len() >= 64 {
                    return None;
                }
                *work = work.checked_sub(32)?;
                frames.push((output.len() - 1, parentheses, false));
            }
            ',' | ';' => {
                if let Some((_, depth, multiple)) = frames.last_mut()
                    && parentheses == *depth
                {
                    *multiple = true;
                }
            }
            '}' => {
                let Some((start, depth, multiple)) = frames.pop() else {
                    return Some(Cow::Borrowed(source));
                };
                let element = output[start + 1..output.len() - 1].trim();
                if !multiple && depth == parentheses && !literal(element) {
                    *work = work.checked_sub(element.len().checked_add(16)?)?;
                    let replacement = format!("CHOOSE({{1}},{element})");
                    output.truncate(start);
                    output.push_str(&replacement);
                    changed = true;
                }
            }
            _ => {}
        }
    }
    Some(
        if changed && frames.is_empty() && quote.is_none() && brackets == 0 {
            Cow::Owned(output)
        } else {
            Cow::Borrowed(source)
        },
    )
}

fn literal(source: &str) -> bool {
    if source.is_empty()
        || super::decimal(source).is_some()
        || source.eq_ignore_ascii_case("true")
        || source.eq_ignore_ascii_case("false")
        || super::formulas::LITERAL_ERRORS
            .iter()
            .any(|error| source.eq_ignore_ascii_case(error))
    {
        return true;
    }
    let Some(body) = source.strip_prefix('"').and_then(|s| s.strip_suffix('"')) else {
        return false;
    };
    let mut chars = body.chars();
    while let Some(c) = chars.next() {
        if c == '"' && chars.next() != Some('"') {
            return false;
        }
    }
    true
}
