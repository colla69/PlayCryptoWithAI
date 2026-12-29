/**
 * Reading a grader's answer: only well-formed grades count, and releases that came out
 * together get the strongest grade, the bad one on a tie.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { GRADES, CATEGORIES, RUBRIC, parseGradeLines, combineGrades } from '../../src/stocks/newsGrade.js';

test('a grader answer is read line by line', () => {
  const { grades, bad } = parseGradeLines('1,2,deal\n2, -2, offering\n\n3,+1,contract\n4\t0\tadmin\n');
  assert.equal(bad.length, 0);
  assert.deepEqual([...grades], [
    [1, { grade: 2, category: 'deal' }],
    [2, { grade: -2, category: 'offering' }],
    [3, { grade: 1, category: 'contract' }],
    [4, { grade: 0, category: 'admin' }],
  ]);
});

test('lines that are not a grade are reported, not guessed', () => {
  const { grades, bad } = parseGradeLines('Here are the grades:\n1,3,deal\n2,x,deal\n3,1\n4,1,deal');
  assert.deepEqual([...grades.keys()], [4]);
  assert.equal(bad.length, 4);
});

test('a category outside the list is kept as other, and case does not matter', () => {
  const { grades } = parseGradeLines('1,1,Partnership\n2,0,ADMIN');
  assert.deepEqual(grades.get(1), { grade: 1, category: 'other' });
  assert.deepEqual(grades.get(2), { grade: 0, category: 'admin' });
});

test('releases that came out together get the grade furthest from zero', () => {
  assert.deepEqual(combineGrades([{ grade: 0, category: 'admin' }, { grade: 2, category: 'deal' }]), { grade: 2, category: 'deal' });
  assert.deepEqual(combineGrades([{ grade: 1, category: 'results' }, { grade: -2, category: 'offering' }]), { grade: -2, category: 'offering' });
});

test('good and bad news of the same strength counts as bad', () => {
  const pair = [{ grade: 2, category: 'clinical' }, { grade: -2, category: 'offering' }];
  assert.deepEqual(combineGrades(pair), { grade: -2, category: 'offering' });
  assert.deepEqual(combineGrades([...pair].reverse()), { grade: -2, category: 'offering' });
});

test('no grade at all combines to none', () => {
  assert.equal(combineGrades([]), null);
});

test('the rubric names every grade and every category it asks for', () => {
  for (const grade of GRADES) assert.match(RUBRIC, new RegExp(`(^|\\s)${grade < 0 ? grade : ` ?${grade}`}\\s`, 'm'));
  for (const category of CATEGORIES) assert.match(RUBRIC, new RegExp(`^  ${category}\\s`, 'm'));
});
