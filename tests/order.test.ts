import { expect, test } from 'vitest';
import { moveTo, nudge } from '../src/lib/order';

const items = [...'abcde'].map((id) => ({ id }));
const ids = (list: { id: string }[]) => list.map((p) => p.id).join('');
const pick = (s: string) => new Set(s);

test('moves pages to a gap', () => {
  expect(ids(moveTo(items, pick('a'), 3))).toBe('bcade');
  expect(ids(moveTo(items, pick('e'), 0))).toBe('eabcd');
  expect(ids(moveTo(items, pick('b'), 5))).toBe('acdeb');
  expect(ids(moveTo(items, pick('ad'), 2))).toBe('badce');
});

test('dropping a page beside itself changes nothing', () => {
  expect(ids(moveTo(items, pick('c'), 2))).toBe('abcde');
  expect(ids(moveTo(items, pick('c'), 3))).toBe('abcde');
});

test('nudges one place and stops at the ends', () => {
  expect(ids(nudge(items, pick('b'), 1))).toBe('acbde');
  expect(ids(nudge(items, pick('b'), -1))).toBe('bacde');
  expect(ids(nudge(items, pick('a'), -1))).toBe('abcde');
  expect(ids(nudge(items, pick('de'), 1))).toBe('abcde');
});
