import { useCallback } from 'react';
import { useQueryClient, type InfiniteData, type QueryClient } from '@tanstack/react-query';
import type { LibraryPage, WorkDetail } from '@openlibrary/contracts/client';
import { api, errorText } from '../api';
import { useToast } from '../components/snackbar';
import { useI18n } from '../i18n';
import { keys } from './queries';

type Listing = LibraryPage | InfiniteData<LibraryPage>;

/** Marks the work in every list and book already loaded, without asking for them again. */
function mark(qc: QueryClient, workId: string, favorite: boolean) {
  const inPage = (p: LibraryPage): LibraryPage =>
    p.items.some((it) => it.workId === workId && it.favorite !== favorite)
      ? { ...p, items: p.items.map((it) => (it.workId === workId ? { ...it, favorite } : it)) }
      : p;
  qc.setQueriesData<Listing>({ queryKey: keys.library }, (d) =>
    !d ? d : 'pages' in d ? { ...d, pages: d.pages.map(inPage) } : inPage(d),
  );
  qc.setQueryData<WorkDetail>(keys.work(workId), (d) => d && { ...d, work: { ...d.work, favorite } });
}

/** The heart changes at once; if the server refuses it goes back and says why. */
export function useSetFavorite() {
  const qc = useQueryClient();
  const toast = useToast();
  const { t } = useI18n();
  return useCallback(
    async (workId: string, favorite: boolean) => {
      mark(qc, workId, favorite);
      try {
        const work = await api.setFavorite(workId, favorite);
        qc.setQueryData(keys.work(workId), work);
        // Again, over any list that was on its way with the old mark.
        mark(qc, workId, favorite);
        // Only the lists of favorites have one book more or less.
        void qc.invalidateQueries({
          queryKey: keys.library,
          predicate: ({ queryKey }) =>
            queryKey.some((k) => !!k && typeof k === 'object' && 'favorite' in k && k.favorite !== undefined),
        });
      } catch (e) {
        mark(qc, workId, !favorite);
        toast(errorText(e, t), { kind: 'error' });
      }
    },
    [qc, toast, t],
  );
}
