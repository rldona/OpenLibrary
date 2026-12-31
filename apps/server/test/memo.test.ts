import { expect, it } from 'vitest';
import { memoByData } from '../src/db/memo.js';
import { openDb, setMeta } from '../src/db/client.js';

it('computes again only after a write, and never keeps what a transaction read', () => {
  const db = openDb(':memory:');
  let n = 0;
  const get = memoByData(db, () => ++n);
  expect([get(), get()]).toEqual([1, 1]);
  setMeta(db, 'x', '1');
  expect([get(), get()]).toEqual([2, 2]);
  expect(() =>
    db.transaction(() => {
      setMeta(db, 'x', '2');
      expect(get()).toBe(3);
      throw new Error('rolled back');
    }),
  ).toThrow('rolled back');
  expect([get(), get()]).toEqual([4, 4]);
});
