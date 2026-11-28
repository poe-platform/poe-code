// gog-axis.c, Copyright (C) 2003-2004 Jody Goldberg. GPL-2.0-or-later.

fn fake_floor(value: f64) -> f64 {
    if value == value.floor() {
        value
    } else {
        value.next_up().floor()
    }
}

// frexp/ldexp evaluation order matters at exact tick boundaries. The normalized
// mantissa is constructed from the IEEE bits so subnormals work without log2.
fn loosen(value: f64, direction: f64) -> f64 {
    if !value.is_finite() {
        return value;
    }
    if value == 0. {
        return direction * f64::EPSILON;
    }
    let (scaled, correction) = if value.is_subnormal() {
        (value * 2_f64.powi(54), -54)
    } else {
        (value, 0)
    };
    let bits = scaled.to_bits();
    let exponent = ((bits >> 52) & 0x7ff) as i32 - 1022 + correction;
    let mantissa = f64::from_bits((bits & 0x800f_ffff_ffff_ffff) | (1022_u64 << 52));
    let mantissa = mantissa + direction * f64::EPSILON;
    if exponent == 1024 {
        mantissa * 2. * 2_f64.powi(1023)
    } else {
        mantissa * 2_f64.powi(exponent)
    }
}

/// GOffice's loose linear bounds: minimum, maximum, major and minor tick steps.
/// Nonfinite or unrepresentable ranges return NaN bounds for caller validation.
pub fn automatic_linear_bounds(mut minimum: f64, mut maximum: f64) -> [f64; 4] {
    if !minimum.is_finite() || !maximum.is_finite() || minimum > maximum {
        return [f64::NAN; 4];
    }
    let mut range = (maximum - minimum).abs();
    if range > 0. && range / (minimum.abs() + maximum.abs()) <= f64::EPSILON {
        range = 0.;
    }
    if range == 0. || range.next_down() <= 0. {
        if maximum > 0. {
            minimum = 0.;
        } else if minimum < 0. {
            maximum = 0.;
        } else {
            maximum = 1.;
            minimum = 0.;
        }
        range = (maximum - minimum).abs();
    }
    let mut step = 10_f64.powf(fake_floor(range.log10()));
    if range / step < 1.6 {
        step /= 5.;
    } else if range / step < 3. {
        step /= 2.;
    } else if range / step > 8. {
        step *= 2.;
    }
    if !step.is_finite() || step <= 0. {
        return [f64::NAN; 4];
    }
    let mut low = step * loosen(minimum / step, -1.).floor();
    let mut high = step * loosen(maximum / step, 1.).ceil();
    if low > 0. && low - 9.99 * step < 0. {
        low = 0.;
    } else if high < 0. && high + 9.99 * step > 0. {
        high = 0.;
    }
    if low < 0. && minimum >= 0. {
        low = 0.;
    } else if high > 0. && maximum <= 0. {
        high = 0.;
    }
    [low, high, step, step / 5.]
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum AxisScale {
    Linear,
    Category,
    Logarithmic,
}

/// Explicit bounds and viewport. Span endpoints are fractions of the viewport;
/// circular axes ignore them. Negative viewport lengths preserve axis direction.
#[derive(Clone, Copy, Debug)]
pub struct AxisRequest {
    pub scale: AxisScale,
    pub minimum: f64,
    pub maximum: f64,
    pub offset: f64,
    pub length: f64,
    pub inverted: bool,
    pub circular: bool,
    pub span: [f64; 2],
}

#[derive(Clone, Copy, Debug)]
pub struct AxisMap {
    kind: AxisScale,
    valid: bool,
    inverted: bool,
    min: f64,
    max: f64,
    scale: f64,
    a: f64,
    b: f64,
    a_inv: f64,
    b_inv: f64,
}

impl AxisMap {
    pub fn new(request: AxisRequest) -> Self {
        let log = request.scale == AxisScale::Logarithmic;
        let category = request.scale == AxisScale::Category;
        let (mut offset, mut length) = (request.offset, request.length);
        if !request.circular {
            offset += request.span[0] * length;
            length *= request.span[1] - request.span[0];
        }
        let valid = request.minimum.is_finite()
            && request.maximum.is_finite()
            && request.minimum < request.maximum
            && (!log || request.minimum > 0.);
        let min = if valid {
            if log {
                request.minimum.ln()
            } else {
                request.minimum
            }
        } else {
            0.
        };
        let max = if valid {
            if log {
                request.maximum.ln()
            } else {
                request.maximum
            }
        } else if log {
            10_f64.ln()
        } else {
            1.
        };
        let scale = 1. / (max - min);
        let a = scale * length;
        let b = if valid && (log || category) {
            offset - a * min
        } else {
            offset
        };
        let a_inv = -scale * length;
        let b_inv = if valid {
            offset + length - a_inv * min
        } else {
            offset + length
        };
        Self {
            kind: request.scale,
            valid,
            inverted: request.inverted,
            min,
            max,
            scale,
            a,
            b,
            a_inv,
            b_inv,
        }
    }

    /// Invalid bounds use 0..1 (linear/category) or 1..10 (logarithmic), while
    /// retaining this flag so callers can show the invalid bound setting.
    pub fn valid(&self) -> bool {
        self.valid
    }

    pub fn normalized(&self, value: f64) -> f64 {
        let value = if self.kind == AxisScale::Logarithmic {
            value.ln()
        } else {
            value
        };
        let mapped = (value - self.min) * self.scale;
        if self.inverted { 1. - mapped } else { mapped }
    }

    /// Does not clamp to axis bounds. Nonpositive log inputs use GOffice's
    /// signed maximum-float sentinel, which path emitters must discard.
    pub fn map(&self, value: f64) -> f64 {
        match self.kind {
            AxisScale::Logarithmic => {
                if value <= 0. {
                    return if self.inverted { -f64::MAX } else { f64::MAX };
                }
                if self.inverted {
                    value.ln() * self.a_inv + self.b_inv
                } else {
                    value.ln() * self.a + self.b
                }
            }
            AxisScale::Category => {
                (if self.inverted {
                    self.min + self.max - value
                } else {
                    value
                }) * self.a
                    + self.b
            }
            AxisScale::Linear => {
                (if self.inverted {
                    self.max - value
                } else {
                    value - self.min
                }) * self.a
                    + self.b
            }
        }
    }

    pub fn inverse(&self, value: f64) -> f64 {
        match self.kind {
            AxisScale::Logarithmic => (if self.inverted {
                (value - self.b_inv) / self.a_inv
            } else {
                (value - self.b) / self.a
            })
            .exp(),
            AxisScale::Category => (if self.inverted {
                self.min + self.max - (value - self.b) / self.a
            } else {
                (value - self.b) / self.a
            })
            .round_ties_even(),
            AxisScale::Linear => {
                if self.inverted {
                    self.max - (value - self.b) / self.a
                } else {
                    (value - self.b) / self.a + self.min
                }
            }
        }
    }

    pub fn derivative(&self, value: f64) -> f64 {
        if self.kind == AxisScale::Logarithmic {
            if value <= 0. {
                f64::NAN
            } else {
                (if self.inverted { self.a_inv } else { self.a }) / value
            }
        } else if self.inverted {
            -self.a
        } else {
            self.a
        }
    }

    pub fn accepts(&self, value: f64) -> bool {
        value.is_finite() && (self.kind != AxisScale::Logarithmic || value > 0.)
    }

    pub fn baseline(&self) -> f64 {
        if self.kind == AxisScale::Logarithmic {
            return if self.inverted {
                self.min * self.a_inv + self.b_inv
            } else {
                self.min * self.a + self.b
            };
        }
        // GOffice deliberately uses the linear formula even for categories.
        let value = if self.min > 0. {
            self.min
        } else if self.max < 0. {
            self.max
        } else {
            0.
        };
        (if self.inverted {
            self.max - value
        } else {
            value - self.min
        }) * self.a
            + self.b
    }

    pub fn bounds(&self) -> [f64; 2] {
        if self.kind == AxisScale::Logarithmic {
            [self.min.exp(), self.max.exp()]
        } else {
            [self.min, self.max]
        }
    }
}
