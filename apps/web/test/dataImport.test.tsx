import { afterEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, screen, waitFor } from '@testing-library/react';
import { IMPORT_ENTITIES, type ImportReport } from '@openlibrary/contracts/client';
import { Data } from '../src/pages/Data';
import { axeViolations, renderUi } from './render';

const NONE = { created: 0, duplicates: 0, invalid: 0 };
const report = (dryRun: boolean, ebooks: ImportReport['counts']['ebooks']): ImportReport => ({
  ...{ dryRun, source: 'zip', issues: [], issuesTotal: 0 },
  counts: {
    ...(Object.fromEntries(IMPORT_ENTITIES.map((e) => [e, NONE])) as ImportReport['counts']),
    ebooks,
  },
});

function serve(ebooks: ImportReport['counts']['ebooks']) {
  const imports: string[] = [];
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (!url.includes('/import')) return new Response('{}', { status: 500 });
      imports.push(url);
      return new Response(JSON.stringify(report(url.includes('dryRun=true'), ebooks)), { status: 200 });
    }),
  );
  const { container } = renderUi(<Data />);
  const input = container.querySelector('input[type=file]')!;
  fireEvent.change(input, { target: { files: [new File(['x'], 'copy.zip')] } });
  return { imports, container };
}

afterEach(() => vi.unstubAllGlobals());

describe('import report', () => {
  it('can be confirmed when it only gives ebooks their corrections back', async () => {
    const { imports, container } = serve({ created: 0, updated: 2, duplicates: 1, invalid: 0 });
    const confirm = await screen.findByRole('button', { name: 'Import 2 records' });
    expect(screen.getAllByRole('columnheader').map((h) => h.textContent)).toEqual([
      'New',
      'Completed',
      'Already there',
      'Invalid',
    ]);
    expect(screen.getByRole('row', { name: 'Ebooks 0 2 1 0' })).toBeTruthy();
    expect(await axeViolations(container.querySelector('table')!)).toEqual([]);
    fireEvent.click(confirm);
    await waitFor(() => expect(imports).toHaveLength(2));
    expect(imports[1]).toContain('dryRun=false');
  });

  it('has no "Completed" column when nothing is completed', async () => {
    serve({ created: 3, duplicates: 0, invalid: 0 });
    await screen.findByRole('button', { name: 'Import 3 records' });
    expect(screen.queryByRole('columnheader', { name: 'Completed' })).toBeNull();
  });
});
