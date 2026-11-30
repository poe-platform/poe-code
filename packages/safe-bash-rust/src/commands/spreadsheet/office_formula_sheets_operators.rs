// ISBETWEEN semantics adapted from Univer information/isbetween at
// 4767b3b309467c283bbd52b725536ca73861e0fc (Apache-2.0, LICENSE.Univer).
// Sheets operator functions reuse the evaluator's typed scalar operators.
use super::{Calculation, Coord, Expr, Value, lookup, unary};

impl Calculation<'_> {
    pub(super) fn sheets_operator(
        &mut self,
        name: &str,
        args: &[Expr],
        pos: Coord,
        depth: usize,
    ) -> Option<Value> {
        let valid = match name {
            "ISBETWEEN" => (3..=5).contains(&args.len()),
            "UMINUS" | "UPLUS" | "UNARY_PERCENT" => args.len() == 1,
            _ => args.len() == 2,
        };
        if !valid {
            return Some(Value::Error("#ERROR!"));
        }
        let mut arrays = Vec::with_capacity(args.len());
        let (mut height, mut width) = (1, 1);
        for arg in args {
            let value = self.eval(arg, pos, depth + 1, true)?;
            // Reject multi-cell scalar arguments before materializing a range.
            // The editor's ordinary dynamic-array mode is not ARRAYFORMULA.
            if matches!(&value, Value::Range(a, b) if a.0 != b.0)
                || !self.sheets_array && lookup::dimensions(&value) != (1, 1)
            {
                return Some(Value::Error("#VALUE!"));
            }
            let rows = self.matrix(value, depth + 1)?;
            if !self.sheets_array
                && let Some(Value::Error(error) | Value::LiteralError(error)) =
                    rows.first()?.first()
            {
                return Some(Value::Error(error));
            }
            height = height.max(rows.len());
            width = width.max(rows.first()?.len());
            arrays.push(rows);
        }
        self.work = self.work.checked_sub(
            height
                .checked_mul(width)?
                .checked_mul(std::mem::size_of::<Value>())?
                .checked_add(height.checked_mul(std::mem::size_of::<Vec<Value>>())?)?,
        )?;
        let mut result = Vec::with_capacity(height);
        for r in 0..height {
            let mut row = Vec::with_capacity(width);
            for c in 0..width {
                self.tick(depth)?;
                let mut values = Vec::with_capacity(args.len());
                for array in &arrays {
                    let value = array
                        .get(if array.len() == 1 { 0 } else { r })
                        .and_then(|row| row.get(if row.len() == 1 { 0 } else { c }))
                        .unwrap_or(&Value::Error("#N/A"));
                    self.charge_value(value)?;
                    values.push(value.clone());
                }
                row.push(self.sheets_operator_values(name, values)?);
            }
            result.push(row);
        }
        if height == 1 && width == 1 {
            result.pop()?.pop()
        } else {
            Some(Value::Matrix(result, Default::default()))
        }
    }

    fn sheets_operator_values(&mut self, name: &str, mut values: Vec<Value>) -> Option<Value> {
        for value in &values {
            if let Value::Error(e) | Value::LiteralError(e) = value {
                return Some(Value::Error(e));
            }
        }
        if name == "ISBETWEEN" {
            let mut inclusive = [true, true];
            for (flag, value) in inclusive.iter_mut().zip(&values[3..]) {
                let Some(number) = value
                    .numeric()
                    .filter(|_| !matches!(value, Value::Text(_) | Value::UninternedText(_)))
                else {
                    return Some(Value::Error("#VALUE!"));
                };
                *flag = number != 0.;
            }
            for value in &values[..3] {
                self.charge_value(value)?;
                self.charge_value(value)?;
            }
            if matches!(
                self.binary(">", values[1].clone(), values[2].clone())?,
                Value::Bool(true)
            ) {
                return Some(Value::Error("#NUM!"));
            }
            let lower = self.binary(
                if inclusive[0] { ">=" } else { ">" },
                values[0].clone(),
                values[1].clone(),
            )?;
            let upper = self.binary(
                if inclusive[1] { "<=" } else { "<" },
                values[0].clone(),
                values[2].clone(),
            )?;
            return Some(match (lower, upper) {
                (Value::Bool(a), Value::Bool(b)) => Value::Bool(a && b),
                (value @ Value::Error(_), _) | (_, value @ Value::Error(_)) => value,
                _ => Value::Error("#VALUE!"),
            });
        }
        let b = values.pop()?;
        let op = match name {
            "UMINUS" | "UPLUS" | "UNARY_PERCENT" => {
                let op = match name {
                    "UMINUS" => b'-',
                    "UPLUS" => b'+',
                    _ => b'%',
                };
                let b = if op == b'+' {
                    b
                } else {
                    self.monetary_operand(b)?
                };
                return Some(unary(op, b));
            }
            "ADD" => "+",
            "MINUS" => "-",
            "DIVIDE" => "/",
            "MULTIPLY" => "*",
            "POW" => "^",
            "EQ" => "=",
            "NE" => "<>",
            "GT" => ">",
            "GTE" => ">=",
            "LT" => "<",
            "LTE" => "<=",
            _ => return Some(Value::Error("#NAME?")),
        };
        self.binary(op, values.pop()?, b)
    }
}
