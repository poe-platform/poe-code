// Additive ETS model adapted from Univer basics/ets-model.ts at
// b2d4af1a8284188a542896f4b9371cf13cae6adf (Apache-2.0, LICENSE.Univer).
// Copyright 2023-present DreamNum Co., Ltd. Modified Rust implementation.
// The unstable-trend fallback applies to seasonal models too, using the
// final observation's seasonal phase. Microsoft's original workbook verifies it.
type Weights = [f64; 3];

const NONSEASONAL: &[Weights] = &[
    [0.9, 0.001, 0.0],
    [0.75, 0.001, 0.0],
    [0.5, 0.001, 0.0],
    [0.25, 0.001, 0.0],
    [0.126, 0.001, 0.0],
    [0.1, 0.001, 0.0],
    [0.002, 0.001, 0.0],
    [0.833333, 0.0833333, 0.0],
    [0.166667, 0.0833333, 0.0],
    [0.998, 0.099, 0.0],
    [0.1, 0.099, 0.0],
    [0.126, 0.125, 0.0],
    [0.666667, 0.166667, 0.0],
    [0.333333, 0.166667, 0.0],
    [0.998, 0.249, 0.0],
    [0.25, 0.249, 0.0],
    [0.5, 0.25, 0.0],
    [0.998, 0.499, 0.0],
    [0.5, 0.499, 0.0],
    [0.666667, 0.5, 0.0],
    [0.998, 0.749, 0.0],
    [0.75, 0.749, 0.0],
    [0.833333, 0.75, 0.0],
    [0.998, 0.899, 0.0],
    [0.9, 0.899, 0.0],
];

const SEASONAL: &[Weights] = &[
    [0.751, 0.001, 0.001],
    [0.501, 0.001, 0.001],
    [0.251, 0.001, 0.001],
    [0.126, 0.001, 0.001],
    [0.998, 0.099, 0.001],
    [0.126, 0.125, 0.001],
    [0.998, 0.249, 0.001],
    [0.5, 0.25, 0.001],
    [0.251, 0.25, 0.001],
    [0.998, 0.499, 0.001],
    [0.501, 0.5, 0.001],
    [0.998, 0.749, 0.001],
    [0.751, 0.75, 0.001],
    [0.998, 0.899, 0.001],
    [0.833333, 0.0833333, 0.0833333],
    [0.166667, 0.0833333, 0.0833333],
    [0.833333, 0.75, 0.0833333],
    [0.9, 0.001, 0.099],
    [0.9, 0.899, 0.099],
    [0.002, 0.001, 0.125],
    [0.666667, 0.166667, 0.166667],
    [0.333333, 0.166667, 0.166667],
    [0.666667, 0.5, 0.166667],
    [0.75, 0.001, 0.249],
    [0.75, 0.749, 0.249],
    [0.251, 0.001, 0.25],
    [0.002, 0.001, 0.25],
    [0.5, 0.25, 0.25],
    [0.251, 0.25, 0.25],
    [0.5, 0.001, 0.499],
    [0.5, 0.499, 0.499],
    [0.002, 0.001, 0.5],
    [0.333333, 0.166667, 0.5],
    [0.25, 0.001, 0.749],
    [0.25, 0.249, 0.749],
    [0.002, 0.001, 0.75],
    [0.166667, 0.0833333, 0.75],
    [0.1, 0.001, 0.899],
    [0.1, 0.099, 0.899],
];

fn slope(values: &[f64], seasons: &[f64]) -> f64 {
    let n = values.len();
    if n < 2 {
        return 0.;
    }
    let center = (n - 1) as f64 / 2.;
    let covariance = values
        .iter()
        .enumerate()
        .map(|(i, v)| (i as f64 - center) * (v - seasons[i % seasons.len()]))
        .sum::<f64>();
    let n = n as f64;
    covariance / (n * (n * n - 1.) / 12.)
}

#[derive(Clone, Debug)]
struct State {
    level: f64,
    trend: f64,
    season: Vec<f64>,
    sse: f64,
}

fn initialize(values: &[f64], period: usize) -> State {
    let mut season = vec![0.; period.max(1)];
    if period > 1 {
        let length = values.len().min(5 * period);
        let width = 2 * period;
        let offset = period / 2 - 1;
        let mut window = values[..width].iter().sum::<f64>();
        let mut counts = vec![0usize; period];
        for i in 0..length - width {
            let phase = (i + offset) % period;
            season[phase] += values[i + offset] - window / width as f64;
            counts[phase] += 1;
            window -= values[i];
            window += values[i + width];
        }
        for (value, count) in season.iter_mut().zip(counts) {
            *value /= count as f64;
        }
        let mean = season.iter().sum::<f64>() / period as f64;
        for value in &mut season {
            *value -= mean;
        }
    }
    let trend = slope(values, &season);
    State {
        level: values[0] - season[0] - trend,
        trend,
        season,
        sse: 0.,
    }
}

impl State {
    fn advance(&mut self, phase: usize, error: f64, weights: Weights) {
        self.level += self.trend + weights[0] * error;
        self.trend += weights[1] * error;
        self.season[phase] += weights[2] * error;
    }
}

fn training_count(length: usize, period: usize) -> usize {
    if length <= 10 {
        length
    } else {
        length - (length * 2 / 5).min(10.max(2 * period).max(length - length * 4 / 5))
    }
}

fn select_weights(
    seed: &State,
    values: &[f64],
    period: usize,
    work: &mut usize,
) -> Option<Weights> {
    let candidates = if period > 1 { SEASONAL } else { NONSEASONAL };
    let count = training_count(values.len(), period);
    let mut best = f64::INFINITY;
    let mut weights = candidates[0];
    for &candidate in candidates {
        *work = work.checked_sub(seed.season.len().checked_mul(8)?)?;
        let mut state = seed.clone();
        let mut loss = 0.;
        for (i, &value) in values.iter().enumerate() {
            *work = work.checked_sub(32)?;
            let phase = i % state.season.len();
            let error = value - (state.level + state.trend + state.season[phase]);
            loss += error * error;
            if loss > best {
                break;
            }
            if i < count {
                state.advance(phase, error, candidate);
            } else {
                state.level += state.trend;
            }
        }
        if loss < best {
            best = loss;
            weights = candidate;
        }
        if loss == 0. {
            break;
        }
    }
    Some(weights)
}

#[derive(Clone, Debug)]
pub(super) struct Fit {
    pub alpha: f64,
    pub beta: f64,
    pub gamma: f64,
    pub m: usize,
    n: usize,
    state: State,
    /// MASE, SMAPE, MAE and RMSE on the scoring window.
    pub accuracy: [f64; 4],
}

pub(super) fn fit(values: &[f64], period: usize, work: &mut usize) -> Option<Fit> {
    let n = values.len();
    let period = if period > 1 && period < n.checked_mul(7)? / 10 {
        period
    } else {
        0
    };
    let phases = period.max(2);
    let length = (7 * phases).div_ceil(2).max(n);
    *work = work.checked_sub(
        length
            .checked_mul(64)?
            .checked_add(period.checked_mul(64)?)?,
    )?;
    let mut training = values.to_vec();
    if n < length {
        let mut trend = slope(values, &[0.]);
        if period > 1 {
            trend = (0..phases)
                .map(|phase| {
                    let observations: Vec<_> = values
                        .iter()
                        .skip(phase)
                        .step_by(phases)
                        .take(4)
                        .copied()
                        .collect();
                    slope(&observations, &[0.])
                })
                .sum::<f64>()
                / phases as f64
                / phases as f64;
        }
        training.extend((n..length).map(|i| values[i % phases] + (i - i % phases) as f64 * trend));
    }
    let mut state = initialize(&training, period);
    let initial_trend = state.trend;
    let mut weights = select_weights(&state, &training, period, work)?;
    let count = training_count(n, period);
    let scoring_start = if count == n { 0 } else { count };
    let (mut naive, mut symmetric, mut absolute, mut squared) = (0., 0., 0., 0.);
    let (mut trend_sum, mut trend_squares) = (0., 0.);
    let trend_start = if n <= 10 { 0 } else { n / 2 };
    let trend_count = if n <= 10 { n } else { n / 2 } as f64;
    for (i, &value) in values.iter().enumerate() {
        let phase = i % state.season.len();
        let prediction = state.level + state.trend + state.season[phase];
        let error = value - prediction;
        state.sse += error * error;
        if i > 0 && i < count {
            naive += (value - values[i - 1]).abs();
        }
        if i >= scoring_start {
            let scale = value.abs() + prediction.abs();
            if scale != 0. {
                symmetric += 2. * error.abs() / scale;
            }
            absolute += error.abs();
            squared += error * error;
        }
        state.advance(phase, error, weights);
        if i > trend_start {
            trend_sum += state.trend;
            trend_squares += state.trend * state.trend;
        }
    }
    let mean_trend = trend_sum / trend_count;
    let deviation = ((trend_squares - trend_sum * trend_sum / (trend_count - 1.))
        / (trend_count - 1.))
        .abs()
        .sqrt();
    if mean_trend == 0. || (deviation / mean_trend).abs() > 1. {
        state.level = values[n - 1] - state.season[(n - 1) % state.season.len()];
        state.trend = initial_trend;
        weights[1] = 0.001;
    }
    let scored = (n - scoring_start) as f64;
    let mae = absolute / scored;
    Some(Fit {
        alpha: weights[0],
        beta: weights[1],
        gamma: weights[2],
        m: period,
        n,
        state,
        accuracy: [
            if naive > 0. {
                mae * (count - 1) as f64 / naive
            } else {
                0.
            },
            symmetric / scored,
            mae,
            (squared / scored).sqrt(),
        ],
    })
}

impl Fit {
    fn at(&self, k: f64) -> f64 {
        let s = if self.m > 0 {
            let idx = ((self.n as f64 - 1.0) + k).rem_euclid(self.m as f64);
            self.state.season.get(idx as usize).copied().unwrap_or(0.0)
        } else {
            0.0
        };
        self.state.level + k * self.state.trend + s
    }

    /// Point forecast `h` steps after the last point (fractional steps interpolate).
    pub fn forecast(&self, h: f64) -> f64 {
        let lo = h.floor();
        let a = self.at(lo);
        if h == lo {
            a
        } else {
            a + (h - lo) * (self.at(lo + 1.0) - a)
        }
    }

    /// Standard deviation of the forecast error `h` steps ahead.
    pub fn forecast_sd(&self, h: f64) -> f64 {
        let sigma = self.state.sse.sqrt() / (self.n.max(1) as f64).sqrt();
        let k = (h.ceil().max(1.0)) - 1.0;
        let (a, b, g) = (self.alpha, self.beta, self.gamma);
        // Σ_{j=1}^{k} (a + b·j)² + seasonal terms, in closed form.
        // Accumulate the square roots with hypot: the variance and k²/k³
        // can overflow while the final standard deviation is still finite.
        // Keep zero coefficients out of infinity products, and do not hide
        // invalid intermediate values with f64::max.
        let root_k = k.sqrt();
        let root_next = (k + 1.).sqrt();
        let mut sd = sigma
            .hypot(sigma * a * root_k)
            .hypot(sigma * a.sqrt() * b.sqrt() * root_k * root_next)
            .hypot(sigma * b * root_k * root_next * (k / 3. + 1. / 6.).sqrt());
        if self.m > 0 {
            let m = self.m as f64;
            let q = (k / m).floor();
            sd = sd
                .hypot(sigma * g.sqrt() * (2. * a + g).sqrt() * q.sqrt())
                .hypot(sigma * g.sqrt() * b.sqrt() * m.sqrt() * q.sqrt() * (q + 1.).sqrt());
        }
        sd
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn distant_prediction_intervals_keep_finite_uncertainty() {
        let mut fit = Fit {
            alpha: 1.,
            beta: 0.,
            gamma: 0.,
            m: 0,
            n: 1,
            state: State {
                level: 0.,
                trend: 0.,
                season: vec![],
                sse: 1.,
            },
            accuracy: [0.; 4],
        };
        // With alpha=1 and beta=0, the forecast is a random walk:
        // h independent unit-variance innovations have standard deviation sqrt(h).
        assert_eq!(fit.forecast_sd(1e308), 1e154);
        fit.alpha = 0.;
        assert_eq!(fit.forecast_sd(1e308), 1.);
        fit.alpha = 1.;
        fit.beta = 1.;
        // Sum of the first h squares grows as h^3/3. Its square root
        // remains representable long after the variance overflows.
        let expected = 1e300 / 3_f64.sqrt();
        assert!((fit.forecast_sd(1e200) / expected - 1.).abs() < 1e-14);
        assert!(fit.forecast_sd(1e308).is_infinite());
        fit.state.sse = 0.;
        assert_eq!(fit.forecast_sd(1e308), 0.);
    }

    #[test]
    fn prediction_intervals_match_independent_innovation_variances() {
        let fit = Fit {
            alpha: 0.4,
            beta: 0.08,
            gamma: 0.1,
            m: 3,
            n: 1,
            state: State {
                level: 0.,
                trend: 0.,
                season: vec![0.; 3],
                sse: 4.,
            },
            accuracy: [0.; 4],
        };
        for h in 1..=25 {
            let variance = 1.
                + (1..h)
                    .map(|j| {
                        let seasonal = if j % 3 == 0 { 0.1 } else { 0. };
                        (0.4 + 0.08 * f64::from(j) + seasonal).powi(2)
                    })
                    .sum::<f64>();
            let expected = 2. * variance.sqrt();
            assert!((fit.forecast_sd(f64::from(h)) / expected - 1.).abs() < 1e-14);
        }
    }
}
