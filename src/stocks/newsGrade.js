/**
 * The grade a press-release headline gets from a language model: the rules the model is
 * given, and the reading of its answer. The grader sees the stock's symbol and the headline
 * and nothing else — no price, no time, no later news — so a grade is something a bot could
 * have had the moment the release came out.
 */

/** From strong good surprise to clearly bad. */
export const GRADES = [2, 1, 0, -1, -2];

export const CATEGORIES = ['offering', 'results', 'clinical', 'deal', 'contract', 'product', 'pivot', 'legal', 'admin', 'other'];

/** The instructions every grader gets, word for word. Changing them means grading again. */
export const RUBRIC = `You grade press-release headlines of US-listed companies, most of them small.
For each headline, judge from the headline alone how the news bears on the share price in
the first hour after it comes out.

Grade (a whole number):
  2   a strong good surprise that changes what the company is worth: a buyout or merger offer
      for the company, a regulator's approval, a clearly positive late-stage trial result, an
      order, contract or funding that is large for a small company, results far above
      expectations with a raised outlook
  1   good but modest or expected: partnerships, product launches, smaller contracts, good
      routine results, encouraging early data, share buybacks, a move to a bigger exchange
  0   nothing for the price: conference appearances, dates of earnings calls, appointments,
      routine reports, sponsorships, awards, law firms' notices to investors, regular
      dividends, housekeeping
 -1   mildly bad: results below expectations, delays, a lowered outlook, a leader leaving
      under a cloud
 -2   clearly bad for the share price: shares, convertible notes or warrants being sold
      (public offering, registered direct offering, private placement, at-the-market
      programme, announced or priced), a reverse split, a going-concern or delisting notice,
      a failed trial, a regulator's rejection, bankruptcy

Category (one word):
  offering  raising money by selling shares, notes or warrants
  results   earnings, financial updates, outlook
  clinical  trial data and regulators' decisions on drugs and devices
  deal      mergers, acquisitions, buyouts, asset sales
  contract  orders, customers, partnerships, grants
  product   launches, technology, patents
  pivot     a new line of business, a crypto or AI treasury plan, a change of name
  legal     lawsuits, law firms' notices, listing and compliance notices, reverse splits
  admin     people, conferences, dates, dividends
  other     none of these

Rules:
- Judge only what the headline says. Look nothing up; you have no prices and must not seek any.
- Grade every line. When unsure, stay with 1, 0 or -1.
- Answer with one line per headline and nothing else: number,grade,category
  for example: 17,-2,offering`;

/**
 * A grader's answer: lines of `number,grade,category`.
 *
 * @param {string} text
 * @returns {{grades: Map<number, {grade:number, category:string}>, bad: string[]}} bad = lines
 *   that are not a grade; a category outside the list is kept as 'other'
 */
export function parseGradeLines(text) {
  const grades = new Map();
  const bad = [];
  for (const raw of text.split('\n')) {
    const line = raw.trim();
    if (!line) continue;
    const match = /^(\d+)\s*[,;\t|]\s*([+-]?\d)\s*[,;\t|]\s*([a-z]+)\s*$/i.exec(line);
    const grade = match ? Number(match[2]) : NaN;
    if (!match || !GRADES.includes(grade)) {
      bad.push(line);
      continue;
    }
    const category = match[3].toLowerCase();
    grades.set(Number(match[1]), { grade, category: CATEGORIES.includes(category) ? category : 'other' });
  }
  return { grades, bad };
}

/**
 * One grade for releases that came out together: the one furthest from 0, and the bad one
 * when a good and a bad one are equally far — a share sale announced beside good results is
 * a share sale.
 *
 * @param {Array<{grade:number, category:string}>} list
 * @returns {{grade:number, category:string}|null} null for an empty list
 */
export function combineGrades(list) {
  let pick = null;
  for (const item of list) {
    if (!pick || Math.abs(item.grade) > Math.abs(pick.grade)
      || (Math.abs(item.grade) === Math.abs(pick.grade) && item.grade < pick.grade)) pick = item;
  }
  return pick;
}
