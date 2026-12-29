/**
 * The table the event studies print: one row per group of events, the same columns in every
 * study so a push, a press release and whatever comes next can be read against each other.
 */
import { summarize } from './pushStudy.js';

const LABEL_WIDTH = 30;
const pct = (value) => `${value >= 0 ? '+' : ''}${(value * 100).toFixed(1)}%`;
const signed = (value) => `${value >= 0 ? '+' : ''}${value.toFixed(2)}`;

/** The column titles for reportLine() rows. `settings` = the study's block in config/stocks.js. */
export function reportHeader(settings) {
  const mid = settings.marks[1];
  return `${''.padEnd(LABEL_WIDTH)}${'n'.padStart(6)}  ${`mean after ${settings.marks.join('/')} min`.padEnd(28)}`
    + `${`median ${mid}m`.padStart(11)}${`up ${mid}m`.padStart(8)}${`best/worst ${settings.bestWorstMinutes}m`.padStart(17)}`
    + `${'R'.padStart(7)}${'R by morning (t)'.padStart(19)}${'mornings>0'.padStart(12)}${`ran ${settings.runPct}%+`.padStart(10)}`;
}

/**
 * One row: the events' summary as text, and the same figures as an object for the JSON output.
 *
 * @param {string} label
 * @param {object[]} events scored events, each with `date`
 * @returns {{text:string, row:object}}
 */
export function reportLine(label, events, settings) {
  const s = summarize(events, settings);
  const row = { label, ...s };
  if (!s.n) return { text: `${label.padEnd(LABEL_WIDTH)}${'0'.padStart(6)}`, row };
  const mid = settings.marks[1];
  const text = label.padEnd(LABEL_WIDTH)
    + String(s.n).padStart(6)
    + `  ${settings.marks.map((mark) => pct(s.mean[mark])).join(' ').padEnd(28)}`
    + pct(s.median[mid]).padStart(11)
    + `${(s.up[mid] * 100).toFixed(0)}%`.padStart(8)
    + `${pct(s.best)}/${pct(s.worst)}`.padStart(17)
    + signed(s.bracketR).padStart(7)
    + `${signed(s.dayMeanR)} (${s.dayT === null ? '–' : s.dayT.toFixed(1)})`.padStart(19)
    + `${s.daysUp} of ${s.days}`.padStart(12)
    + `${(s.ran * 100).toFixed(0)}%`.padStart(10);
  return { text, row };
}
