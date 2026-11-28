// CHECK, index and generated expressions reference the current row. Rename whole
// identifier tokens, leaving literals, function names and collations intact.
pub(super) fn rename_expression_column(expression: &str, old: &str, new: &str) -> String {
    let mut output = String::with_capacity(expression.len());
    let mut chars = expression.char_indices().peekable();
    let mut previous = "";
    while let Some((start, ch)) = chars.next() {
        let quote = match ch {
            '\'' | '"' | '`' => Some(ch),
            '[' => Some(']'),
            _ => None,
        };
        if let Some(end_quote) = quote {
            let mut closed = false;
            while let Some((_, next)) = chars.next() {
                if next == end_quote {
                    if end_quote != ']' && chars.peek().is_some_and(|(_, c)| *c == end_quote) {
                        chars.next();
                    } else {
                        closed = true;
                        break;
                    }
                }
            }
            if !closed {
                output.push_str(&expression[start..]);
                break;
            }
        } else if ch.is_alphanumeric() || ch == '_' || !ch.is_ascii() {
            while chars.peek().is_some_and(|(_, c)| {
                c.is_alphanumeric() || matches!(c, '_' | '$') || !c.is_ascii()
            }) {
                chars.next();
            }
        } else {
            output.push(ch);
            continue;
        }
        let end = chars.peek().map_or(expression.len(), |(i, _)| *i);
        let token = &expression[start..end];
        let identifier = match quote {
            Some(q) => token[1..token.len() - 1].replace(&format!("{q}{q}"), &q.to_string()),
            None => token.to_string(),
        };
        let following = expression[end..].trim_start();
        if ch != '\''
            && identifier.eq_ignore_ascii_case(old)
            && !following.starts_with(['(', '.'])
            && !(token.eq_ignore_ascii_case("X") && following.starts_with('\''))
            && !previous.eq_ignore_ascii_case("COLLATE")
        {
            if let Some(q) = quote {
                output.push(ch);
                output.push_str(&new.replace(q, &format!("{q}{q}")));
                output.push(q);
            } else {
                output.push_str(new);
            }
        } else {
            output.push_str(token);
        }
        previous = token;
    }
    output
}
