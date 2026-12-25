use super::super::super::xlsx_idx_to_col_ref;
use super::{INVALID, State, Value, error, number, string, u16_at};

fn reference(data: &[u8], unicode: bool) -> Result<(String, usize), String> {
    let raw_row = u16_at(data, 0)?;
    let raw_column = if unicode {
        u16_at(data, 2)?
    } else {
        u16::from(*data.get(2).ok_or(INVALID)?)
    };
    let (row, column, relative_row, relative_column) = if unicode {
        if raw_column & 0x3f00 != 0 {
            return Err(INVALID.into());
        }
        (
            raw_row,
            raw_column & 255,
            raw_column & 0x8000 != 0,
            raw_column & 0x4000 != 0,
        )
    } else {
        (
            raw_row & 0x3fff,
            raw_column,
            raw_row & 0x8000 != 0,
            raw_row & 0x4000 != 0,
        )
    };
    Ok((
        format!(
            "{}{}{}{}",
            if relative_column { "" } else { "$" },
            xlsx_idx_to_col_ref(usize::from(column)),
            if relative_row { "" } else { "$" },
            u32::from(row) + 1
        ),
        if unicode { 4 } else { 3 },
    ))
}

pub(super) fn read(
    bytes: &[u8],
    unicode: bool,
    codepage: u16,
    state: &mut State<'_>,
) -> Result<String, String> {
    let mut stack: Vec<String> = Vec::new();
    let mut at = 0;
    while let Some(&raw) = bytes.get(at) {
        state.budget.tick_loop()?;
        at += 1;
        if raw >= 0x80 {
            return Err("ssconvert: invalid XLS formula token\n".into());
        }
        let token = if raw >= 0x20 {
            0x20 | (raw & 0x1f)
        } else {
            raw
        };
        let value = match token {
            3..=17 => {
                let right = stack.pop().ok_or(INVALID)?;
                let left = stack.pop().ok_or(INVALID)?;
                let operator = [
                    "+", "-", "*", "/", "^", "&", "<", "<=", "=", ">=", ">", "<>", " ", ",", ":",
                ][usize::from(token - 3)];
                state.charge(left.len() + right.len() + 4)?;
                format!("({left}{operator}{right})")
            }
            0x12..=0x15 => {
                let value = stack.pop().ok_or(INVALID)?;
                state.charge(value.len() + 3)?;
                match token {
                    0x12 => format!("+({value})"),
                    0x13 => format!("-({value})"),
                    0x14 => format!("({value})%"),
                    _ => format!("({value})"),
                }
            }
            0x16 => String::new(),
            0x17 => {
                let count = usize::from(*bytes.get(at).ok_or(INVALID)?);
                let text = string(&bytes[at..], true, unicode, codepage, state)?;
                let width = if unicode && bytes.get(at + 1).is_some_and(|b| b & 1 != 0) {
                    2
                } else {
                    1
                };
                at += 1 + usize::from(unicode) + count * width;
                state.charge(text.len() * 2 + 2)?;
                format!("\"{}\"", text.replace('"', "\"\""))
            }
            0x19 => {
                let flags = *bytes.get(at).ok_or(INVALID)?;
                u16_at(bytes, at + 1)?;
                at += 3;
                if flags == 0x10 {
                    let argument = stack.pop().ok_or(INVALID)?;
                    state.charge(argument.len() + 5)?;
                    format!("SUM({argument})")
                } else if flags & !0x43 == 0 {
                    continue;
                } else {
                    return Err("ssconvert: unsupported XLS formula attribute\n".into());
                }
            }
            0x1c => {
                let value = error(*bytes.get(at).ok_or(INVALID)?)?.to_owned();
                at += 1;
                value
            }
            0x1d => {
                let value = match bytes.get(at) {
                    Some(0) => "FALSE",
                    Some(1) => "TRUE",
                    _ => return Err(INVALID.into()),
                };
                at += 1;
                value.into()
            }
            0x1e => {
                let value = u16_at(bytes, at)?.to_string();
                at += 2;
                value
            }
            0x1f => {
                let Value::Number(n) = number(bytes, at)? else {
                    return Err(INVALID.into());
                };
                at += 8;
                n.to_string()
            }
            0x24 => {
                let (value, length) = reference(&bytes[at..], unicode)?;
                at += length;
                value
            }
            0x25 => {
                let length = if unicode { 8 } else { 6 };
                let data = bytes.get(at..at + length).ok_or(INVALID)?;
                let first = if unicode {
                    vec![data[0], data[1], data[4], data[5]]
                } else {
                    vec![data[0], data[1], data[4]]
                };
                let last = if unicode {
                    vec![data[2], data[3], data[6], data[7]]
                } else {
                    vec![data[2], data[3], data[5]]
                };
                at += length;
                format!(
                    "{}:{}",
                    reference(&first, unicode)?.0,
                    reference(&last, unicode)?.0
                )
            }
            0x21 | 0x22 => {
                let arguments = if token == 0x22 {
                    let n = usize::from(*bytes.get(at).ok_or(INVALID)? & 0x7f);
                    at += 1;
                    Some(n)
                } else {
                    None
                };
                let id = u16_at(bytes, at)?;
                at += 2;
                let (name, fixed) = match id {
                    0 => ("COUNT", None),
                    1 => ("IF", None),
                    2 => ("ISNA", Some(1)),
                    3 => ("ISERROR", Some(1)),
                    4 => ("SUM", None),
                    5 => ("AVERAGE", None),
                    6 => ("MIN", None),
                    7 => ("MAX", None),
                    8 => ("ROW", None),
                    9 => ("COLUMN", None),
                    10 => ("NA", Some(0)),
                    15 => ("SIN", Some(1)),
                    16 => ("COS", Some(1)),
                    17 => ("TAN", Some(1)),
                    20 => ("SQRT", Some(1)),
                    24 => ("ABS", Some(1)),
                    25 => ("INT", Some(1)),
                    27 => ("ROUND", Some(2)),
                    32 => ("LEN", Some(1)),
                    34 => ("TRUE", Some(0)),
                    35 => ("FALSE", Some(0)),
                    36 => ("AND", None),
                    37 => ("OR", None),
                    38 => ("NOT", Some(1)),
                    39 => ("MOD", Some(2)),
                    65 => ("DATE", Some(3)),
                    66 => ("TIME", Some(3)),
                    67 => ("DAY", Some(1)),
                    68 => ("MONTH", Some(1)),
                    69 => ("YEAR", Some(1)),
                    115 => ("LEFT", None),
                    116 => ("RIGHT", None),
                    124 => ("FIND", None),
                    169 => ("COUNTA", None),
                    221 => ("TODAY", Some(0)),
                    _ => {
                        return Err(format!(
                            "ssconvert: unsupported XLS formula function {id}\n"
                        ));
                    }
                };
                let arguments = arguments
                    .or(fixed)
                    .ok_or("ssconvert: unsupported XLS fixed-arity formula function\n")?;
                let start = stack.len().checked_sub(arguments).ok_or(INVALID)?;
                let size = stack[start..].iter().map(String::len).sum::<usize>()
                    + arguments
                    + name.len()
                    + 2;
                state.charge(size)?;
                let value = format!("{name}({})", stack[start..].join(","));
                stack.truncate(start);
                value
            }
            _ => {
                return Err(format!(
                    "ssconvert: unsupported XLS formula token 0x{raw:02x}\n"
                ));
            }
        };
        state.charge(32 + value.len())?;
        stack.push(value);
    }
    if stack.len() != 1 {
        return Err(INVALID.into());
    }
    Ok(stack.pop().unwrap())
}
