// gog-axis.c, Copyright (C) 2003-2004 Jody Goldberg. GPL-2.0-or-later.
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
