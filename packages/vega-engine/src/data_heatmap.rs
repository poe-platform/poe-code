use super::*;
fn evaluate(param: &Value, row: &R, context: &RenderContext, budget: &mut Budget) -> Result<R> {
    if let Some(expr) = param.get("expr") {
        context.evaluate(&text(expr), row, budget)
    } else {
        R::from_value(param, budget, 0)
    }
}
fn grid(row: &R, field: &str) -> R {
    if field.is_empty() {
        row.clone()
    } else {
        row.field(field)
    }
}
fn dimension(value: &R) -> Result<usize> {
    let n = value.number();
    if !n.is_finite() || n < 0. || n.fract() != 0. || n > u32::MAX as f64 {
        Err("Invalid heatmap grid dimensions".into())
    } else {
        Ok(n as usize)
    }
}
pub(super) fn transform(
    rows: &mut [R],
    op: &Value,
    context: &RenderContext,
    budget: &mut Budget,
) -> Result<()> {
    let fieldname = op.get("field").map(text).unwrap_or_default();
    let output = op.get("as").map(text).unwrap_or("image".into());
    let shared = text(get(op, "resolve")) == "shared";
    let maximum = |row: &R, budget: &mut Budget| -> Result<f64> {
        let value = grid(row, &fieldname);
        if let Some(R::Array(values)) = value.get("values") {
            let values = values.borrow();
            budget.charge(values.values.len())?;
            Ok(values
                .values
                .iter()
                .map(R::number)
                .filter(|v| !v.is_nan())
                .fold(f64::NEG_INFINITY, f64::max))
        } else {
            Ok(f64::NAN)
        }
    };
    let mut global = f64::NEG_INFINITY;
    if shared {
        for row in rows.iter() {
            global = global.max(maximum(row, budget)?);
        }
    }
    let mut total_pixels = 0usize;
    for row in rows {
        let grid = grid(row, &fieldname);
        let width = dimension(&grid.field("width"))?;
        let height = dimension(&grid.field("height"))?;
        let edge = |key: &str, default: usize| -> Result<usize> {
            match grid.get(key) {
                Some(v) if v.truthy() => dimension(&v),
                _ => Ok(default),
            }
        };
        let [x1, y1, x2, y2] = [
            edge("x1", 0)?,
            edge("y1", 0)?,
            edge("x2", width)?,
            edge("y2", height)?,
        ];
        if x2 <= x1 || y2 <= y1 || x2 > width || y2 > height {
            return Err("Invalid heatmap grid crop".into());
        }
        let pixels = (x2 - x1)
            .checked_mul(y2 - y1)
            .ok_or("Heatmap pixel limit exceeded")?;
        total_pixels = total_pixels
            .checked_add(pixels)
            .ok_or("Heatmap pixel limit exceeded")?;
        budget.items(total_pixels)?;
        budget.charge(pixels.saturating_mul(32))?;
        let mut rgba = Vec::with_capacity(
            pixels
                .checked_mul(4)
                .ok_or("Heatmap pixel limit exceeded")?,
        );
        let max = if shared {
            global
        } else {
            maximum(row, budget)?
        };
        let mut proxy = row.shallow_copy(budget)?;
        let values = grid.get("values");
        proxy.set_field("$max", R::Number(max), budget)?;
        for y in y1..y2 {
            proxy.set_field("$y", R::Number((y - y1) as f64), budget)?;
            for x in x1..x2 {
                let value = match &values {
                    Some(R::Array(v)) => v
                        .borrow()
                        .values
                        .get(y * width + x)
                        .map(R::number)
                        .unwrap_or(f64::NAN),
                    _ => 0.,
                };
                proxy.set_field("$x", R::Number((x - x1) as f64), budget)?;
                proxy.set_field("$value", R::Number(value), budget)?;
                let color = evaluate(get(op, "color"), &proxy, context, budget)?;
                let rgb = match color {
                    R::Null | R::Undefined => [136, 136, 136],
                    R::String(_) | R::Color(_) => {
                        let s = color.text().to_ascii_lowercase();
                        let rgba = svg_renderer_rust::color::css_named_color(&s)
                            .or_else(|| svg_renderer_rust::color::parse_color(&s).ok())
                            .unwrap_or([0; 4]);
                        [rgba[0], rgba[1], rgba[2]]
                    }
                    _ => return Err("Invalid heatmap color value".into()),
                };
                let opacity = evaluate(get(op, "opacity"), &proxy, context, budget)?;
                if matches!(opacity, R::Object(_) | R::Array(_)) {
                    return Err("Invalid heatmap opacity value".into());
                }
                let alpha = if !opacity.truthy() && get(op, "opacity").get("expr").is_none() {
                    value / max
                } else {
                    opacity.number()
                };
                rgba.extend_from_slice(&rgb);
                rgba.push((255. * alpha).trunc().clamp(0., 255.) as u8);
            }
        }
        let image = svg_renderer_rust::raster::Image {
            width: (x2 - x1) as u32,
            height: (y2 - y1) as u32,
            rgba,
        };
        let png = svg_renderer_rust::png::encode(
            &image,
            pixels.saturating_mul(8).saturating_add(1024),
            None,
        )?;
        budget.charge(png.len().saturating_mul(2))?;
        const ALPHABET: &[u8; 64] =
            b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
        let mut url = String::with_capacity(22 + png.len().div_ceil(3) * 4);
        url.push_str("data:image/png;base64,");
        for chunk in png.chunks(3) {
            let value = (u32::from(chunk[0]) << 16)
                | (u32::from(*chunk.get(1).unwrap_or(&0)) << 8)
                | u32::from(*chunk.get(2).unwrap_or(&0));
            for (i, shift) in [18, 12, 6, 0].into_iter().enumerate() {
                url.push(if i <= chunk.len() {
                    ALPHABET[((value >> shift) & 63) as usize] as char
                } else {
                    '='
                });
            }
        }
        row.set_field(&output, R::string(&url), budget)?;
    }
    Ok(())
}
#[cfg(test)]
mod tests {
    use super::*;
    fn json(s: &str) -> Value {
        mcp_protocol_rust::json::parse(s.as_bytes(), Default::default()).unwrap()
    }
    fn run(rows: &str, op: &str, budget: &mut Budget) -> Result<Vec<R>> {
        let Value::Array(rows) = json(rows) else {
            panic!()
        };
        super::super::transform(
            rows.iter()
                .map(|v| R::from_value(v, budget, 0))
                .collect::<Result<_>>()?,
            &[json(op)],
            &mut RenderContext::default(),
            budget,
        )
    }
    fn pixels(row: &R, fieldname: &str, width: u32, height: u32) -> Vec<u8> {
        let url = row.field(fieldname).text();
        assert!(url.starts_with("data:image/png;base64,"));
        svg_renderer_rust::raster::render(&format!(r#"<svg width="{width}" height="{height}"><image width="{width}" height="{height}" href="{url}"/></svg>"#), svg_renderer_rust::raster::Options{scale:1.,max_pixels:100,max_operations:100000,fonts:&[]}).unwrap().rgba
    }
    #[test]
    fn heatmap_pixels_match_upstream_crop_opacity_and_expressions() {
        let result = run(
            r#"[{"width":3,"height":2,"x1":1,"x2":3,"values":[0,1,2,3,4,8]}]"#,
            r#"{"type":"heatmap"}"#,
            &mut Budget::new(100000, 100),
        )
        .unwrap();
        assert!(result[0].get("$x").is_none());
        assert_eq!(
            pixels(&result[0], "image", 2, 2),
            [
                136, 136, 136, 31, 136, 136, 136, 63, 136, 136, 136, 127, 136, 136, 136, 255
            ]
        );
        let result=run(r#"[{"grid":{"width":2,"height":1,"values":[1,2]}},{"grid":{"width":2,"height":1,"values":[4,8]}}]"#,r#"{"type":"heatmap","field":"grid","resolve":"shared","color":{"expr":"datum.$x ? 'blue' : 'red'"},"opacity":{"expr":"datum.$value/datum.$max"},"as":"raster"}"#,&mut Budget::new(100000,100)).unwrap();
        assert_eq!(
            pixels(&result[0], "raster", 2, 1),
            [255, 0, 0, 31, 0, 0, 255, 63]
        );
        assert_eq!(
            pixels(&result[1], "raster", 2, 1),
            [255, 0, 0, 127, 0, 0, 255, 255]
        );
    }
    #[test]
    fn heatmap_pixel_expressions_reuse_the_grid_with_linear_work() {
        let mut rows = vec![R::object([
            ("width".into(), R::Number(50.)),
            ("height".into(), R::Number(50.)),
            ("values".into(), R::array(vec![R::Number(1.); 2500])),
        ])];
        let op = json(
            r#"{"type":"heatmap","opacity":{"expr":"datum.$value / datum.$max"},"color":{"expr":"datum.$x < 25 ? 'red' : 'blue'"}}"#,
        );
        let context = RenderContext::default();
        let mut budget = Budget::new(500000, 10000);
        budget.graph = Some(context.graph.clone());
        transform(&mut rows, &op, &context, &mut budget).unwrap();
    }
    #[test]
    fn heatmap_rejects_invalid_and_excessive_grids_before_allocation() {
        for row in [
            r#"[{"width":1000000000,"height":1000000000}]"#,
            r#"[{"width":2,"height":2,"x1":3}]"#,
            r#"[{"width":2,"height":-1}]"#,
        ] {
            assert!(run(row, r#"{"type":"heatmap"}"#, &mut Budget::new(10000, 100)).is_err());
        }
        assert!(
            run(
                r#"[{"width":10,"height":10}]"#,
                r#"{"type":"heatmap"}"#,
                &mut Budget::new(10, 1000)
            )
            .is_err()
        );
    }
}
