import fs from 'node:fs';
import { describe, expect, it } from 'vitest';
import { paperIndex, type PaperBook } from '../src/ebooks/paper.js';

const { paper, ebooks } = JSON.parse(
  fs.readFileSync(new URL('../../../packages/contracts/fixtures/paper-match.json', import.meta.url), 'utf8'),
) as { paper: PaperBook[]; ebooks: (Omit<PaperBook, 'workId'> & { case: string; expect: string[] })[] };

describe('also on paper', () => {
  const find = paperIndex(paper);
  it.each(ebooks)('$case', (e) => expect(find(e)).toEqual(e.expect));
});
