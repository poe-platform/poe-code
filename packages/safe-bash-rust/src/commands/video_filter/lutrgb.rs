use super::Raster;

pub(super) fn apply(raw: &str, image: &mut Raster, limit: usize) -> Result<(), String> {
    // Evaluate each possible byte once, then apply the tables in place. Bound
    // expression work independently of frame size, including nested input.
    if raw.len() > 4096 || raw.len().saturating_mul(256) > limit.saturating_mul(32) {
        return Err("lutrgb: expression work limit exceeded".into());
    }
    let mut expressions = ["val"; 4];
    for (position, option) in raw.split(':').filter(|s| !s.is_empty()).enumerate() {
        let (component, expression) = if let Some((key, value)) = option.split_once('=') {
            let component = match key.trim() {
                "r" | "c0" => 0,
                "g" | "c1" => 1,
                "b" | "c2" => 2,
                "a" | "c3" => 3,
                _ => return Err(format!("lutrgb: unsupported option {key}")),
            };
            (component, value)
        } else {
            (position, option)
        };
        *expressions
            .get_mut(component)
            .ok_or("lutrgb: too many component expressions")? =
            expression.trim().trim_matches('\'');
    }
    let mut tables = [std::array::from_fn::<_, 256, _>(|v| v as u8); 4];
    if image
        .pixels
        .len()
        .saturating_mul(4)
        .saturating_add(size_of_val(&tables))
        > limit
    {
        return Err("lutrgb: image and lookup tables exceed memory budget".into());
    }
    for (expression, table) in expressions.into_iter().zip(&mut tables) {
        if expression == "val" {
            continue;
        }
        for (value, entry) in table.iter_mut().enumerate() {
            let mut parser = Expression {
                rest: expression,
                value: value as f64,
                width: image.width as f64,
                height: image.height as f64,
            };
            let result = parser
                .parse(0, 0)
                .map_err(|message| format!("lutrgb: {message}: {expression}"))?;
            if !parser.rest.trim().is_empty() || result.is_nan() {
                return Err(format!("lutrgb: invalid expression: {expression}"));
            }
            // FFmpeg clips to the component range, then truncates to integer.
            *entry = result.clamp(0., 255.) as u8;
        }
    }
    for pixel in &mut image.pixels {
        for (value, table) in pixel.iter_mut().zip(&tables) {
            *value = table[usize::from(*value)];
        }
    }
    image.gray = false;
    Ok(())
}

struct Expression<'a> {
    rest: &'a str,
    value: f64,
    width: f64,
    height: f64,
}

impl Expression<'_> {
    fn parse(&mut self, precedence: u8, depth: usize) -> Result<f64, &'static str> {
        if depth >= 32 {
            return Err("expression nesting limit exceeded");
        }
        self.rest = self.rest.trim_start();
        let mut value = match self.rest.as_bytes().first().copied() {
            Some(sign @ (b'+' | b'-')) => {
                self.rest = &self.rest[1..];
                let value = self.parse(3, depth + 1)?;
                if sign == b'-' { -value } else { value }
            }
            Some(b'(') => {
                self.rest = &self.rest[1..];
                let value = self.parse(0, depth + 1)?;
                self.rest = self
                    .rest
                    .trim_start()
                    .strip_prefix(')')
                    .ok_or("unclosed parenthesis")?;
                value
            }
            Some(b'0'..=b'9' | b'.') => {
                let bytes = self.rest.as_bytes();
                let mut end = 0;
                while bytes
                    .get(end)
                    .is_some_and(|c| c.is_ascii_digit() || *c == b'.')
                {
                    end += 1;
                }
                if matches!(bytes.get(end), Some(b'e' | b'E')) {
                    end += 1;
                    if matches!(bytes.get(end), Some(b'+' | b'-')) {
                        end += 1;
                    }
                    while bytes.get(end).is_some_and(u8::is_ascii_digit) {
                        end += 1;
                    }
                }
                let value = self.rest[..end].parse().map_err(|_| "invalid number")?;
                self.rest = &self.rest[end..];
                value
            }
            _ => {
                let end = self
                    .rest
                    .bytes()
                    .take_while(u8::is_ascii_alphanumeric)
                    .count();
                let name = &self.rest[..end];
                self.rest = &self.rest[end..];
                match name {
                    "val" | "clipval" => self.value,
                    "negval" => 255. - self.value,
                    "minval" => 0.,
                    "maxval" => 255.,
                    "w" => self.width,
                    "h" => self.height,
                    _ => return Err("unsupported expression"),
                }
            }
        };
        loop {
            self.rest = self.rest.trim_start();
            let Some(operator) = self.rest.as_bytes().first().copied() else {
                break;
            };
            let binding = match operator {
                b'+' | b'-' => 1,
                b'*' | b'/' => 2,
                _ => break,
            };
            if binding < precedence {
                break;
            }
            self.rest = &self.rest[1..];
            let right = self.parse(binding + 1, depth + 1)?;
            value = match operator {
                b'+' => value + right,
                b'-' => value - right,
                b'*' => value * right,
                b'/' => value / right,
                _ => unreachable!(),
            };
        }
        Ok(value)
    }
}
