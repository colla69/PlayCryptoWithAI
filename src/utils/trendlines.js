/**
 * Diagonal trendline breaks: pure, causal detection.
 *
 * Shared by the event study (src/scripts/runTrendlineEventStudy.mjs) and by any strategy
 * built on it later, so the rule that was measured is the rule that trades.
 *
 * A swing high at index i with window k is known at bar i + k, never earlier. `lineBreaks`
 * uses a pivot only once it is confirmed, so an event at bar t depends on bars 0..t only.
 * tests/utils/trendlines.test.js cuts the series short and checks that no earlier event moves.
 *
 * The functions work on plain number series. Pass log prices for a price line, RSI values for
 * an RSI line, and negated series for the mirror case (uptrend line through swing lows).
 */

/**
 * Indices i where values[i] is strictly above every other value in [i - k, i + k].
 * The same rule as supportResistance.js: a tie is not a pivot.
 */
export function swingHighs(values, k = 5) {
  const out = [];
  for (let i = k; i < values.length - k; i++) {
    const v = values[i];
    if (!Number.isFinite(v)) continue;
    let isHigh = true;
    for (let j = i - k; j <= i + k && isHigh; j++) {
      if (j !== i && !(values[j] < v)) isHigh = false; // a NaN neighbour fails too
    }
    if (isHigh) out.push(i);
  }
  return out;
}

/**
 * First breaks of the falling line through the last two confirmed swing highs.
 *
 * At each bar t the line runs through the last two swing highs confirmed by t (p1 before p2),
 * and exists only when p2 is lower than p1 and p1 is at most `maxAge` bars back. Bar t is a
 * break when closeValues[t] is above the line by more than the margin, and no bar after the
 * first anchor did that before: each line gives one event, on its first break.
 *
 * `flat: true` tests the horizontal line at the second pivot instead: the control that shows
 * what the slope adds.
 *
 * @param {object} args
 * @param {number[]} args.pivotValues  series the pivots are read from (log high, RSI)
 * @param {number[]} args.closeValues  series tested against the line (log close, RSI)
 * @param {number|number[]} args.margin  distance above the line that counts as a break
 * @returns {Array<{t:number, p1:number, p2:number, line:number, excess:number}>}
 */
export function lineBreaks({ pivotValues, closeValues, margin, k = 5, maxAge = 60, flat = false }) {
  const marginAt = typeof margin === 'number' ? () => margin : (i) => margin[i];
  const pivots = swingHighs(pivotValues, k);
  const events = [];
  let confirmed = 0; // pivots[0..confirmed) are known at bar t

  for (let t = 0; t < closeValues.length; t++) {
    while (confirmed < pivots.length && pivots[confirmed] + k <= t) confirmed++;
    if (confirmed < 2) continue;

    const p1 = pivots[confirmed - 2];
    const p2 = pivots[confirmed - 1];
    const v1 = pivotValues[p1];
    const v2 = pivotValues[p2];
    if (!(v2 < v1) || t - p1 > maxAge) continue;

    const slope = flat ? 0 : (v2 - v1) / (p2 - p1);
    const lineAt = (x) => v2 + slope * (x - p2);
    const isAbove = (x) => closeValues[x] > lineAt(x) + marginAt(x);
    if (!isAbove(t)) continue;

    // The sloped line starts at its first anchor; the flat one only exists from the second.
    let first = true;
    for (let j = (flat ? p2 : p1) + 1; j < t && first; j++) {
      if (isAbove(j)) first = false;
    }
    if (first) events.push({ t, p1, p2, line: lineAt(t), excess: closeValues[t] - lineAt(t) });
  }
  return events;
}
