/**
 * Small, dependency-free probability library.
 *
 * Everything here is standard numerical recipes material: regularised
 * incomplete beta and gamma for the t/F/chi-square tails, and a rational
 * Chebyshev approximation of erfc for the normal tail. Accuracy is around 1e-7
 * relative, which is four orders of magnitude tighter than the rounding
 * tolerance of a reported p-value.
 *
 * Why hand-rolled instead of a stats package: a p-value recomputation is the
 * core claim of this project, so it should be inspectable and testable rather
 * than delegated.
 */

const LANCZOS = [
  76.18009172947146, -86.50532032941677, 24.01409824083091,
  -1.231739572450155, 0.1208650973866179e-2, -0.5395239384953e-5,
];

export function logGamma(x) {
  let y = x;
  let tmp = x + 5.5;
  tmp -= (x + 0.5) * Math.log(tmp);
  let series = 1.000000000190015;
  for (let j = 0; j < 6; j++) series += LANCZOS[j] / ++y;
  return -tmp + Math.log((2.5066282746310005 * series) / x);
}

function betaContinuedFraction(a, b, x) {
  const MAX_ITER = 300;
  const EPS = 3e-12;
  const TINY = 1e-300;

  const qab = a + b;
  const qap = a + 1;
  const qam = a - 1;

  let c = 1;
  let d = 1 - (qab * x) / qap;
  if (Math.abs(d) < TINY) d = TINY;
  d = 1 / d;
  let h = d;

  for (let m = 1; m <= MAX_ITER; m++) {
    const m2 = 2 * m;

    let aa = (m * (b - m) * x) / ((qam + m2) * (a + m2));
    d = 1 + aa * d;
    if (Math.abs(d) < TINY) d = TINY;
    c = 1 + aa / c;
    if (Math.abs(c) < TINY) c = TINY;
    d = 1 / d;
    h *= d * c;

    aa = (-(a + m) * (qab + m) * x) / ((a + m2) * (qap + m2));
    d = 1 + aa * d;
    if (Math.abs(d) < TINY) d = TINY;
    c = 1 + aa / c;
    if (Math.abs(c) < TINY) c = TINY;
    d = 1 / d;
    const del = d * c;
    h *= del;

    if (Math.abs(del - 1) < EPS) break;
  }

  return h;
}

/** Regularised incomplete beta function I_x(a, b). */
export function incompleteBeta(a, b, x) {
  if (x <= 0) return 0;
  if (x >= 1) return 1;

  const front = Math.exp(
    logGamma(a + b) - logGamma(a) - logGamma(b)
    + a * Math.log(x) + b * Math.log(1 - x)
  );

  if (x < (a + 1) / (a + b + 2)) {
    return (front * betaContinuedFraction(a, b, x)) / a;
  }
  return 1 - (front * betaContinuedFraction(b, a, 1 - x)) / b;
}

function gammaSeries(a, x) {
  const MAX_ITER = 300;
  const EPS = 3e-12;

  let sum = 1 / a;
  let term = sum;
  let ap = a;

  for (let n = 1; n <= MAX_ITER; n++) {
    ap++;
    term *= x / ap;
    sum += term;
    if (Math.abs(term) < Math.abs(sum) * EPS) break;
  }

  return sum * Math.exp(-x + a * Math.log(x) - logGamma(a));
}

function gammaContinuedFraction(a, x) {
  const MAX_ITER = 300;
  const EPS = 3e-12;
  const TINY = 1e-300;

  let b = x + 1 - a;
  let c = 1 / TINY;
  let d = 1 / b;
  let h = d;

  for (let i = 1; i <= MAX_ITER; i++) {
    const an = -i * (i - a);
    b += 2;
    d = an * d + b;
    if (Math.abs(d) < TINY) d = TINY;
    c = b + an / c;
    if (Math.abs(c) < TINY) c = TINY;
    d = 1 / d;
    const del = d * c;
    h *= del;
    if (Math.abs(del - 1) < EPS) break;
  }

  return Math.exp(-x + a * Math.log(x) - logGamma(a)) * h;
}

/** Upper regularised incomplete gamma Q(a, x). */
export function upperIncompleteGamma(a, x) {
  if (x < 0 || a <= 0) return NaN;
  if (x === 0) return 1;
  if (x < a + 1) return 1 - gammaSeries(a, x);
  return gammaContinuedFraction(a, x);
}

const ERFC_COEFFICIENTS = [
  -1.3026537197817094, 6.4196979235649026e-1, 1.9476473204185836e-2,
  -9.561514786808631e-3, -9.46595344482036e-4, 3.66839497852761e-4,
  4.2523324806907e-5, -2.0278578112534e-5, -1.624290004647e-6,
  1.303655835580e-6, 1.5626441722e-8, -8.5238095915e-8,
  6.529054439e-9, 5.059343495e-9, -9.91364156e-10,
  -2.27365122e-10, 9.6467911e-11, 2.394038e-12, -6.886027e-12,
  8.94487e-13, 3.13092e-13, -1.12708e-13, 3.81e-16, 7.106e-15,
  -1.523e-15, -9.4e-17, 1.21e-16, -2.8e-17,
];

/** Complementary error function, fractional error < 1.2e-7. */
export function erfc(x) {
  const z = Math.abs(x);
  const t = 2 / (2 + z);
  const ty = 4 * t - 2;

  let d = 0;
  let dd = 0;
  for (let j = ERFC_COEFFICIENTS.length - 1; j > 0; j--) {
    const tmp = d;
    d = ty * d - dd + ERFC_COEFFICIENTS[j];
    dd = tmp;
  }

  const ans = t * Math.exp(-z * z + 0.5 * (ERFC_COEFFICIENTS[0] + ty * d) - dd);
  return x >= 0 ? ans : 2 - ans;
}

/** Two-tailed p-value for a normal deviate. */
export function normalTwoSidedP(z) {
  if (!Number.isFinite(z)) return 0;
  return erfc(Math.abs(z) / Math.SQRT2);
}

/** Two-tailed p-value for a t statistic. */
export function tTwoSidedP(t, df) {
  if (!(df > 0)) return NaN;
  if (!Number.isFinite(t)) return 0;
  return incompleteBeta(df / 2, 0.5, df / (df + t * t));
}

/** Upper-tail p-value for an F statistic. */
export function fUpperP(f, df1, df2) {
  if (!(df1 > 0) || !(df2 > 0)) return NaN;
  if (f < 0) return NaN;
  return incompleteBeta(df2 / 2, df1 / 2, df2 / (df2 + df1 * f));
}

/** Upper-tail p-value for a chi-square statistic. */
export function chiSquareUpperP(x, df) {
  if (!(df > 0) || x < 0) return NaN;
  return upperIncompleteGamma(df / 2, x / 2);
}

/** Two-tailed p-value for a correlation coefficient with `df` degrees of freedom. */
export function correlationTwoSidedP(r, df) {
  if (!(df > 0)) return NaN;
  if (Math.abs(r) >= 1) return NaN;
  const t = r * Math.sqrt(df / (1 - r * r));
  return tTwoSidedP(t, df);
}

/** Significant digits after the decimal point in a reported number. */
export function decimalPlaces(raw) {
  const match = String(raw).match(/\.(\d+)/);
  return match ? match[1].length : 0;
}

/**
 * Half a unit in the last reported place. A p-value reported as `.03` is
 * consistent with anything in [.025, .035].
 */
export function roundingTolerance(places) {
  return 0.5 * Math.pow(10, -places) + 1e-12;
}
