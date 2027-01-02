use super::*;
pub(super) fn links(
    rows: &mut [R],
    op: &Value,
    context: &RenderContext,
    budget: &mut Budget,
) -> Result<()> {
    enum Accessor {
        Field(String),
        Expression(Expression),
    }
    let fields = ["sourceX", "sourceY", "targetX", "targetY"]
        .iter()
        .zip(["source.x", "source.y", "target.x", "target.y"])
        .map(|(name, default)| {
            if let Some(value) = op.get(name) {
                if let Some(expr) = value.get("expr") {
                    Ok(Accessor::Expression(Expression::parse(
                        &text(expr),
                        budget,
                    )?))
                } else if matches!(value, Value::String(_)) {
                    Ok(Accessor::Field(text(value)))
                } else {
                    Err(format!(
                        "Linkpath {name} requires a field or expression accessor"
                    ))
                }
            } else {
                Ok(Accessor::Field(default.into()))
            }
        })
        .collect::<Result<Vec<_>>>()?;
    let orient = op.get("orient").map(text).unwrap_or("vertical".into());
    let shape = op.get("shape").map(text).unwrap_or("line".into());
    let output = op.get("as").map(text).unwrap_or("path".into());
    if !["horizontal", "vertical", "radial"].contains(&orient.as_str()) {
        return Err(format!("Unknown link orientation: {orient}"));
    }
    for row in rows {
        budget.charge(1)?;
        let mut values = [0.; 4];
        for (i, field) in fields.iter().enumerate() {
            let value = match field {
                Accessor::Field(field) => row.field(field),
                Accessor::Expression(expr) => expr.evaluate_runtime(
                    &variables(context, row, expr.dependencies()),
                    budget,
                    &|name, args, budget| context.call_runtime(name, args, budget),
                )?,
            };
            value.coercion_work(budget)?;
            values[i] = value.number();
        }
        let (a, b, c, d) = (values[0], values[1], values[2], values[3]);
        let radial = orient == "radial";
        let (sx, sy, tx, ty) = if radial {
            (b * a.cos(), b * a.sin(), d * c.cos(), d * c.sin())
        } else {
            (a, b, c, d)
        };
        if [sx, sy, tx, ty].iter().any(|v| !v.is_finite()) {
            (row).set_field(&output, R::Null, budget)?;
            continue;
        }
        let mut path = format!("M{sx},{sy}");
        match shape.as_str() {
            "line" => path.push_str(&format!("L{tx},{ty}")),
            "arc" => {
                let radius = (tx - sx).hypot(ty - sy) / 2.;
                let angle = (ty - sy).atan2(tx - sx).to_degrees();
                path.push_str(&format!("A{radius},{radius} {angle} 0 1 {tx},{ty}"));
            }
            "orthogonal" => {
                if radial {
                    let sweep = if (c - a).abs() > std::f64::consts::PI {
                        c <= a
                    } else {
                        c > a
                    };
                    path.push_str(&format!(
                        "A{b},{b} 0 0,{} {},{}L{tx},{ty}",
                        u8::from(sweep),
                        b * c.cos(),
                        b * c.sin()
                    ));
                } else if orient == "horizontal" {
                    path.push_str(&format!("V{ty}H{tx}"));
                } else {
                    path.push_str(&format!("H{tx}V{ty}"));
                }
            }
            "curve" | "diagonal" => {
                let controls = if shape == "curve" {
                    let dx = tx - sx;
                    let dy = ty - sy;
                    let u = (dx + dy) / 5.;
                    let v = (dy - dx) / 5.;
                    [sx + u, sy + v, tx + v, ty - u]
                } else if radial {
                    let r = (b + d) / 2.;
                    [r * a.cos(), r * a.sin(), r * c.cos(), r * c.sin()]
                } else if orient == "horizontal" {
                    [(sx + tx) / 2., sy, (sx + tx) / 2., ty]
                } else {
                    [sx, (sy + ty) / 2., tx, (sy + ty) / 2.]
                };
                path.push_str(&format!(
                    "C{},{} {},{} {tx},{ty}",
                    controls[0], controls[1], controls[2], controls[3]
                ));
            }
            _ => return Err(format!("Unknown link shape: {shape}")),
        }
        (row).set_field(&output, R::string(&path), budget)?;
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn link_coordinates_support_expression_accessors_and_context_signals() {
        let mut budget = Budget::new(100000, 1000);
        let mut context = RenderContext::default();
        context.signals.insert("offset".into(), R::Number(10.));
        let row = R::object([
            (
                "source".into(),
                R::object([("x".into(), R::Number(1.)), ("y".into(), R::Number(2.))]),
            ),
            (
                "target".into(),
                R::object([("x".into(), R::Number(3.)), ("y".into(), R::Number(4.))]),
            ),
        ]);
        let op=mcp_protocol_rust::json::parse(br#"{"type":"linkpath","sourceX":{"expr":"datum.source.x+offset"},"sourceY":"source.y","targetX":{"expr":"datum.target.x*2"},"targetY":{"expr":"datum.target.y-1"}}"#,Default::default()).unwrap();
        let rows =
            crate::data::transform(vec![row.clone()], &[op], &mut context, &mut budget).unwrap();
        assert_eq!(rows[0], row);
        assert_eq!(row.field("path"), R::string("M11,2L6,3"));
    }
}
