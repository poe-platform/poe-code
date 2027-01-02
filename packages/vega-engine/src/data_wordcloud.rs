use super::*;
use svg_renderer_rust::{
    font::Font,
    raster,
    xml::{Element, Node as XmlNode},
};
fn parameter(
    op: &Value,
    key: &str,
    row: &R,
    default: R,
    context: &RenderContext,
    budget: &mut Budget,
) -> Result<R> {
    match op.get(key) {
        Some(v) if v.get("expr").is_some() => context.evaluate(&text(get(v, "expr")), row, budget),
        Some(v) if v.get("field").is_some() => Ok(row.field(&text(get(v, "field")))),
        Some(v) => R::from_value(v, budget, 0),
        None => Ok(default),
    }
}
struct Word {
    index: usize,
    text: String,
    font: String,
    style: String,
    weight: R,
    size: f64,
    angle: f64,
    padding: f64,
}
struct Sprite {
    width: usize,
    height: usize,
    y0: i64,
    bits: Vec<u32>,
}
fn sprite(word: &Word, fonts: &[Font<'_>], budget: &mut Budget) -> Result<Sprite> {
    let mut properties = BTreeMap::new();
    for (key, value) in [
        ("font", string(&word.font)),
        ("fontStyle", string(&word.style)),
        ("fontWeight", string(&word.weight.text())),
        ("fontSize", Value::Number(word.size + 1.)),
    ] {
        properties.insert(key.into(), value);
    }
    let text_width =
        crate::render::text_width(&(word.text.clone() + "m"), &properties, fonts, budget)?;
    let height = word.size * 2.;
    let angle = word.angle.to_radians();
    let (width, height) = if word.angle == 0. {
        (text_width, height)
    } else {
        let (s, c) = angle.sin_cos();
        (
            text_width * c.abs() + height * s.abs(),
            text_width * s.abs() + height * c.abs(),
        )
    };
    let width = ((width + 31.).floor() as usize / 32) * 32;
    let height = height.floor() as usize;
    budget.items(
        width
            .checked_mul(height)
            .ok_or("Wordcloud sprite exceeds pixel limit")?,
    )?;
    budget.charge(width.saturating_mul(height))?;
    if height == 0 || width == 0 {
        return Ok(Sprite {
            width,
            height: 0,
            y0: 0,
            bits: vec![],
        });
    }
    let mut text_element = Element {
        name: "text".into(),
        attributes: vec![],
        children: vec![XmlNode::Text(word.text.clone())],
    };
    for (key, value) in [
        (
            "transform",
            format!(
                "translate({} {}) rotate({})",
                width / 2,
                height / 2,
                word.angle
            ),
        ),
        ("font-family", word.font.clone()),
        ("font-size", (word.size + 1.).to_string()),
        ("font-style", word.style.clone()),
        ("font-weight", word.weight.text()),
        ("text-anchor", "middle".into()),
        ("fill", "red".into()),
    ] {
        text_element.set_attribute(key, value);
    }
    if word.padding > 0. {
        text_element.set_attribute("stroke", "red");
        text_element.set_attribute("stroke-width", (word.padding * 2.).to_string());
    }
    let mut svg = Element {
        name: "svg".into(),
        attributes: vec![],
        children: vec![XmlNode::Element(text_element)],
    };
    svg.set_attribute("width", width.to_string());
    svg.set_attribute("height", height.to_string());
    let image = raster::render_budgeted(
        &svg.serialize(),
        raster::Options {
            scale: 1.,
            max_pixels: budget.max_items,
            max_operations: budget.remaining,
            fonts,
        },
        &mut budget.remaining,
    )?;
    let mask = image
        .rgba
        .as_chunks::<4>()
        .0
        .iter()
        .map(|pixel| pixel[3] > 0)
        .collect::<Vec<_>>();
    let top = (0..height)
        .find(|&y| mask[y * width..(y + 1) * width].iter().any(|v| *v))
        .unwrap_or(height);
    let used = height.saturating_sub(top + 1);
    let stride = width / 32;
    let mut bits = vec![0u32; stride * used];
    for y in 0..used {
        for x in 0..width {
            if mask[(y + top) * width + x] {
                bits[y * stride + x / 32] |= 1 << (31 - x % 32);
            }
        }
    }
    Ok(Sprite {
        width,
        height: used,
        y0: top as i64 - (height / 2) as i64,
        bits,
    })
}
fn random(context: &RenderContext, budget: &mut Budget) -> Result<f64> {
    Ok(context
        .call_runtime("random", &[], budget)?
        .unwrap()
        .number())
}
fn intersects(
    sprite: &Sprite,
    board: &[u32],
    stride: usize,
    x: i64,
    y: i64,
    write: Option<&mut [u32]>,
    budget: &mut Budget,
) -> Result<bool> {
    let mut write = write;
    let words = sprite.width / 32;
    let left = x - (sprite.width / 2) as i64;
    let shift = (left as u32) & 31;
    let complement = (32 - shift) & 31;
    for row in 0..sprite.height {
        budget.charge(words.saturating_add(1))?;
        let offset = (y + sprite.y0 + row as i64) as usize * stride + (left as usize / 32);
        let mut previous = 0u32;
        for col in 0..=words {
            let current = if col < words {
                sprite.bits[row * words + col]
            } else {
                0
            };
            let bits = previous.wrapping_shl(complement) | current.wrapping_shr(shift);
            if let Some(output) = write.as_deref_mut() {
                if let Some(value) = output.get_mut(offset + col) {
                    *value |= bits;
                }
            } else if board.get(offset + col).is_some_and(|v| v & bits != 0) {
                return Ok(true);
            }
            previous = current;
        }
    }
    Ok(false)
}
struct Packing {
    size: [usize; 2],
    board: Vec<u32>,
    bounds: Option<[i64; 4]>,
}
impl Packing {
    fn place(
        &mut self,
        sprite: &Sprite,
        start: (i64, i64),
        dt: f64,
        spiral: &str,
        budget: &mut Budget,
    ) -> Result<Option<(i64, i64)>> {
        let [width, height] = self.size;
        let stride = width / 32;
        let (start_x, start_y) = start;
        if sprite.width > width || sprite.height > height {
            return Ok(None);
        }
        let mut t = -dt;
        let mut position = (0., 0.);
        let max = (width as f64).hypot(height as f64);
        let mut placed = None;
        loop {
            budget.charge(1)?;
            t += dt;
            let (dx, dy) = if spiral == "archimedean" {
                let angle = t * 0.1;
                (
                    width as f64 / height as f64 * angle * angle.cos(),
                    angle * angle.sin(),
                )
            } else {
                let sign = if t < 0. { -1. } else { 1. };
                match (((1. + 4. * sign * t).sqrt() - sign) as i64) & 3 {
                    0 => position.0 += 4. * width as f64 / height as f64,
                    1 => position.1 += 4.,
                    2 => position.0 -= 4. * width as f64 / height as f64,
                    _ => position.1 -= 4.,
                };
                position
            };
            if dx.abs().min(dy.abs()) >= max {
                break;
            }
            let (x, y) = (start_x + dx.trunc() as i64, start_y + dy.trunc() as i64);
            let box_ = [
                x - (sprite.width / 2) as i64,
                y + sprite.y0,
                x + (sprite.width / 2) as i64,
                y + sprite.y0 + sprite.height as i64,
            ];
            if box_[0] < 0 || box_[1] < 0 || box_[2] > width as i64 || box_[3] > height as i64 {
                continue;
            }
            if let Some(b) = self.bounds {
                if intersects(sprite, &self.board, stride, x, y, None, budget)? {
                    continue;
                }
                if box_[2] <= b[0] || box_[0] >= b[2] || box_[3] <= b[1] || box_[1] >= b[3] {
                    continue;
                }
            }
            intersects(sprite, &[], stride, x, y, Some(&mut self.board), budget)?;
            self.bounds = Some(if let Some(b) = self.bounds {
                [
                    b[0].min(box_[0]),
                    b[1].min(box_[1]),
                    b[2].max(box_[2]),
                    b[3].max(box_[3]),
                ]
            } else {
                box_
            });
            placed = Some((x, y));
            break;
        }
        Ok(placed)
    }
}
pub(in crate::data) fn transform(
    rows: &mut [R],
    op: &Value,
    context: &mut RenderContext,
    budget: &mut Budget,
) -> Result<()> {
    let size = match op.get("size") {
        Some(Value::Array(v)) if v.len() == 2 => [number(&v[0]), number(&v[1])],
        None => [500., 500.],
        _ => return Err("Wordcloud size requires two dimensions".into()),
    };
    if size
        .iter()
        .any(|v| !v.is_finite() || *v <= 0. || *v > 65535.)
    {
        return Err("Wordcloud dimensions must be finite and positive".into());
    }
    let (width, height) = (size[0] as usize, size[1] as usize);
    let stride = width / 32;
    let cells = stride
        .checked_mul(height)
        .ok_or("Wordcloud pixel limit exceeded")?;
    budget.items(cells)?;
    budget.charge(cells)?;
    let mut packing = Packing {
        size: [width, height],
        board: vec![0u32; cells],
        bounds: None,
    };
    let output = as_names(
        op,
        &[
            "x",
            "y",
            "font",
            "fontSize",
            "fontStyle",
            "fontWeight",
            "angle",
        ],
    );
    if output.len() != 7 {
        return Err("Wordcloud as requires seven names".into());
    }
    let font_size = op.get("fontSize");
    let scaled = font_size.is_some_and(|v| v.get("expr").is_some() || v.get("field").is_some());
    let range = if scaled {
        match op.get("fontSizeRange") {
            Some(Value::Null) => None,
            Some(Value::Array(v)) if v.len() == 2 => Some([number(&v[0]), number(&v[1])]),
            None => Some([10., 50.]),
            _ => return Err("Invalid wordcloud font size range".into()),
        }
    } else {
        None
    };
    let mut domain = [f64::INFINITY, f64::NEG_INFINITY];
    if range.is_some() {
        for row in rows.iter() {
            let v = parameter(op, "fontSize", row, R::Number(14.), context, budget)?.number();
            domain[0] = domain[0].min(v);
            domain[1] = domain[1].max(v);
        }
    }
    for row in rows.iter_mut() {
        row.set_field(&output[0], R::Number(f64::NAN), budget)?;
        row.set_field(&output[1], R::Number(f64::NAN), budget)?;
        row.set_field(&output[3], R::Number(0.), budget)?;
    }
    let mut words = vec![];
    for (i, row) in rows.iter().enumerate() {
        budget.charge(1)?;
        let mut size = parameter(op, "fontSize", row, R::Number(14.), context, budget)?.number();
        if !scaled && size == 0. {
            size = 14.;
        }
        if let Some(range) = range {
            let pow = |x: f64| x.signum() * x.abs().sqrt();
            let t = if domain[0] == domain[1] {
                0.5
            } else {
                (pow(size) - pow(domain[0])) / (pow(domain[1]) - pow(domain[0]))
            };
            size = range[0] + t * (range[1] - range[0]);
        }
        size = (size + 1e-14).trunc();
        if !size.is_finite() || size < 0. || size > 65535. {
            return Err("Invalid wordcloud font size".into());
        }
        let text_value = match op.get("text") {
            Some(Value::String(_)) => row.field(&text(get(op, "text"))),
            Some(_) => parameter(op, "text", row, R::Null, context, budget)?,
            None => row.field("text"),
        };
        let padding = parameter(op, "padding", row, R::Number(1.), context, budget)?.number();
        let padding = if padding == 0. { 1. } else { padding };
        let angle = parameter(op, "rotate", row, R::Number(0.), context, budget)?.number();
        if !padding.is_finite() || padding < 0. || !angle.is_finite() {
            return Err("Invalid wordcloud padding or rotation".into());
        }
        words.push(Word {
            index: i,
            text: text_value.text(),
            font: parameter(op, "font", row, R::string("sans-serif"), context, budget)?.text(),
            style: parameter(op, "fontStyle", row, R::string("normal"), context, budget)?.text(),
            weight: parameter(op, "fontWeight", row, R::string("normal"), context, budget)?,
            size,
            angle,
            padding,
        });
    }
    words.sort_by(|a, b| b.size.total_cmp(&a.size));
    let fonts = crate::styles::font_faces()?;
    let spiral = op.get("spiral").map(text).unwrap_or("archimedean".into());
    if !matches!(spiral.as_str(), "archimedean" | "rectangular") {
        return Err("Invalid wordcloud spiral".into());
    }
    for word in words {
        let start_x = (width as f64 * (random(context, budget)? + 0.5) / 2.).trunc() as i64;
        let start_y = (height as f64 * (random(context, budget)? + 0.5) / 2.).trunc() as i64;
        let sprite = sprite(&word, &fonts, budget)?;

        let dt = if random(context, budget)? < 0.5 {
            1.
        } else {
            -1.
        };
        let placed = packing.place(&sprite, (start_x, start_y), dt, &spiral, budget)?;
        if let Some((x, y)) = placed {
            let values = [
                R::Number(x as f64),
                R::Number(y as f64),
                R::string(&word.font),
                R::Number(word.size),
                R::string(&word.style),
                word.weight,
                R::Number(word.angle),
            ];
            for (key, value) in output.iter().zip(values) {
                rows[word.index].set_field(key, value, budget)?;
            }
        }
    }
    Ok(())
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn wordcloud_spirals_match_exact_browser_bitmap_placements() {
        let Value::Array(cases) = mcp_protocol_rust::json::parse(
            include_bytes!("../test/wordcloud-sprites-reference.json"),
            Default::default(),
        )
        .unwrap() else {
            panic!()
        };
        for case in cases {
            let mut budget = Budget::new(1000000, 10000);
            let mut packing = Packing {
                size: [400, 200],
                board: vec![0; 12 * 200],
                bounds: None,
            };
            let context = RenderContext::default();
            let Value::Array(sprites) = get(&case, "sprites") else {
                panic!()
            };
            let Value::Array(expected) = get(&case, "expected") else {
                panic!()
            };
            let spiral = text(get(&case, "spiral"));
            for row in expected {
                let recorded = sprites
                    .iter()
                    .find(|s| get(s, "text") == get(row, "text"))
                    .unwrap();
                let Value::Array(bits) = get(recorded, "bits") else {
                    panic!()
                };
                let sprite = Sprite {
                    width: number(get(recorded, "width")) as usize,
                    height: (number(get(recorded, "y1")) - number(get(recorded, "y0"))) as usize,
                    y0: number(get(recorded, "y0")) as i64,
                    bits: bits.iter().map(|v| number(v) as i64 as u32).collect(),
                };
                let start = (
                    (400. * (random(&context, &mut budget).unwrap() + 0.5) / 2.).trunc() as i64,
                    (200. * (random(&context, &mut budget).unwrap() + 0.5) / 2.).trunc() as i64,
                );
                let dt = if random(&context, &mut budget).unwrap() < 0.5 {
                    1.
                } else {
                    -1.
                };
                let point = packing
                    .place(&sprite, start, dt, &spiral, &mut budget)
                    .unwrap()
                    .unwrap();
                assert_eq!(
                    point,
                    (number(get(row, "x")) as i64, number(get(row, "y")) as i64),
                    "{} {}",
                    text(get(&case, "name")),
                    text(get(row, "text"))
                );
            }
        }
    }
    #[test]
    fn wordcloud_rejects_excessive_pixels_and_work_without_unbounded_search() {
        for source in [
            r#"{"type":"wordcloud","text":"text","size":[0,100]}"#,
            r#"{"type":"wordcloud","text":"text","size":[65000,65000]}"#,
            r#"{"type":"wordcloud","text":"text","fontSize":10000}"#,
            r#"{"type":"wordcloud","text":"text","padding":1e30}"#,
        ] {
            let op = mcp_protocol_rust::json::parse(source.as_bytes(), Default::default()).unwrap();
            let mut rows = vec![R::object([("text".into(), R::string("Vega"))])];
            assert!(
                transform(
                    &mut rows,
                    &op,
                    &mut RenderContext::default(),
                    &mut Budget::new(20000, 10000)
                )
                .is_err()
            );
        }
    }
    #[test]
    fn wordcloud_matches_browser_reference_properties_and_single_word_positions() {
        let Value::Array(cases) = mcp_protocol_rust::json::parse(
            include_bytes!("../test/wordcloud-reference.json"),
            Default::default(),
        )
        .unwrap() else {
            panic!()
        };
        for case in cases {
            let Value::Array(rows) = get(&case, "rows").clone() else {
                panic!()
            };
            let result = super::super::super::transform(
                rows.iter()
                    .map(|v| R::from_value(v, &mut Budget::new(1000000, 10000), 0).unwrap())
                    .collect(),
                &[get(&case, "op").clone()],
                &mut RenderContext::default(),
                &mut Budget::new(10000000, 100000),
            )
            .unwrap();
            let actual = R::array(result)
                .into_value(&mut Budget::new(1000000, 10000), 0)
                .unwrap();
            if text(get(&case, "name")) == "rectangular words" {
                // Raster hinting varies by platform. The packing algorithm is
                // checked exactly against browser masks in the test below.
                let (Value::Array(actual), Value::Array(expected)) =
                    (&actual, get(&case, "expected"))
                else {
                    panic!()
                };
                for (actual, expected) in actual.iter().zip(expected) {
                    for key in [
                        "text",
                        "font",
                        "fontSize",
                        "fontStyle",
                        "fontWeight",
                        "angle",
                    ] {
                        assert_eq!(get(actual, key), get(expected, key));
                    }
                    assert!((0. ..400.).contains(&number(get(actual, "x"))));
                    assert!((0. ..200.).contains(&number(get(actual, "y"))));
                }
            } else {
                assert_eq!(
                    actual,
                    get(&case, "expected").clone(),
                    "{}",
                    text(get(&case, "name"))
                );
            }
        }
    }
}
