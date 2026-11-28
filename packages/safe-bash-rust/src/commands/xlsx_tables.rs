use super::{Dialect, Filter, Table, escaped, xlsx_idx_to_col_ref};
use std::fmt::Write;

pub(super) fn area([r1, c1, r2, c2]: [usize; 4], absolute: bool) -> String {
    let dollar = if absolute { "$" } else { "" };
    if (r1, r2) == (0, 1048575) {
        return format!(
            "{dollar}{}:{dollar}{}",
            xlsx_idx_to_col_ref(c1),
            xlsx_idx_to_col_ref(c2)
        );
    }
    if (c1, c2) == (0, 16383) {
        return format!("{dollar}{}:{dollar}{}", r1 + 1, r2 + 1);
    }
    let first = format!("{dollar}{}{dollar}{}", xlsx_idx_to_col_ref(c1), r1 + 1);
    if (r1, c1) == (r2, c2) {
        first
    } else {
        format!(
            "{first}:{dollar}{}{dollar}{}",
            xlsx_idx_to_col_ref(c2),
            r2 + 1
        )
    }
}

fn attribute(source: &str, remaining: &mut usize) -> Option<String> {
    *remaining = remaining.checked_sub(source.len().checked_mul(7)?)?;
    Some(escaped(source).replace('\t', "&#9;").replace('\n', "&#10;"))
}

pub(super) fn filter(source: &Filter, limit: usize, dialect: Dialect) -> Option<String> {
    let Some(fields) = &source.fields else {
        return Some(String::new());
    };
    let mut remaining = limit.checked_sub(128)?;
    if dialect == Dialect::Gnumeric {
        let [r1, c1, r2, c2] = source.area;
        let area = format!(
            "{}{}:{}{}",
            xlsx_idx_to_col_ref(c1),
            r1 + 1,
            xlsx_idx_to_col_ref(c2),
            r2 + 1
        );
        let mut columns = String::new();
        for (index, field) in fields {
            if field.conditions.is_empty() {
                continue;
            }
            remaining = remaining.checked_sub(128)?;
            write!(
                columns,
                r#"<filterColumn colId="{index}"><customFilters{}>"#,
                if field.conditions.len() > 1 {
                    r#" and="true""#
                } else {
                    ""
                }
            )
            .ok()?;
            for (operator, value) in &field.conditions {
                remaining = remaining.checked_sub(96)?;
                write!(
                    columns,
                    r#"<customFilter operator="{operator}" val="{}"/>"#,
                    super::xml_escape_text(value)
                        .replace("&apos;", "'")
                        .replace('\t', "&#9;")
                        .replace('\n', "&#10;")
                        .replace('\r', "&#13;")
                )
                .ok()?;
            }
            columns.push_str("</customFilters></filterColumn>");
        }
        return Some(if columns.is_empty() {
            format!(r#"<autoFilter ref="{area}"/>"#)
        } else {
            format!(r#"<autoFilter ref="{area}">{columns}</autoFilter>"#)
        });
    }

    let mut output = format!(r#"<autoFilter ref="{}">"#, area(source.area, false));
    let hidden = if source.show_buttons {
        0
    } else {
        source.area[3].checked_sub(source.area[1])?.checked_add(1)?
    };
    remaining = remaining.checked_sub(fields.len().checked_add(hidden)?.checked_mul(64)?)?;
    let indices: std::collections::BTreeSet<_> = fields
        .keys()
        .copied()
        .chain((0..=source.area[3].checked_sub(source.area[1])?).filter(|_| !source.show_buttons))
        .collect();
    for index in indices {
        let field = fields.get(&index);
        if field.is_none() && source.show_buttons {
            continue;
        }
        remaining = remaining.checked_sub(128)?;
        write!(
            output,
            r#"<filterColumn colId="{index}"{}>"#,
            if source.show_buttons && (source.area[1]..=source.area[3]).contains(&index) {
                ""
            } else {
                r#" hiddenButton="1""#
            }
        )
        .ok()?;
        if let Some(field) = field {
            if field
                .conditions
                .first()
                .is_some_and(|(op, _)| *op == "equal")
            {
                write!(
                    output,
                    "<filters{}>",
                    if field
                        .conditions
                        .iter()
                        .any(|(op, value)| *op == "equal" && value.is_empty())
                    {
                        r#" blank="1""#
                    } else {
                        ""
                    }
                )
                .ok()?;
                for (_, value) in field
                    .conditions
                    .iter()
                    .filter(|(op, value)| *op == "equal" && !value.is_empty())
                {
                    remaining = remaining.checked_sub(32)?;
                    write!(
                        output,
                        r#"<filter val="{}"/>"#,
                        attribute(value, &mut remaining)?
                    )
                    .ok()?;
                }
                output.push_str("</filters>");
            } else {
                write!(output, r#"<customFilters and="{}">"#, field.conjunction).ok()?;
                for (operator, value) in &field.conditions {
                    remaining = remaining.checked_sub(96)?;
                    write!(
                        output,
                        r#"<customFilter operator="{operator}" val="{}"/>"#,
                        attribute(value, &mut remaining)?
                    )
                    .ok()?;
                }
                output.push_str("</customFilters>");
            }
        }
        output.push_str("</filterColumn>");
    }
    output.push_str("</autoFilter>");
    Some(output)
}

pub(super) fn write(table: &Table, id: usize, limit: usize) -> Option<Vec<u8>> {
    let mut definition = table.definition.clone();
    let value = id.to_string();
    if let Some((_, old)) = definition.attrs.iter_mut().find(|(key, _)| key == "id") {
        *old = value;
    } else {
        definition.attrs.push(("id".into(), value));
    }
    crate::commands::archive::office::xlsx_gnumeric::serialize(
        &[super::super::xml::Node::Element(definition)],
        limit,
    )
    .ok()
}
