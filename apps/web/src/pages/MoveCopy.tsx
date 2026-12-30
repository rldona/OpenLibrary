/** Where a copy goes, in one press: the rooms of the house with their furniture and shelves as buttons. */
import { useState } from 'react';
import type { CopyDTO } from '@openlibrary/contracts/client';
import { errorText } from '../api';
import { Modal } from '../components/dialog';
import { useToast } from '../components/snackbar';
import { ErrorState, LoadingState } from '../components/states';
import { moveCopies, roomsOf } from '../lib/places';
import { flattenLocations, useInvalidate, useLocations } from '../lib/queries';
import { useI18n } from '../i18n';

export function MoveCopy({ copy, title, onClose }: { copy: CopyDTO; title: string; onClose: () => void }) {
  const { t } = useI18n();
  const tree = useLocations();
  const rooms = roomsOf(flattenLocations(tree.data));
  const [busy, setBusy] = useState(false);
  const invalidate = useInvalidate();
  const toast = useToast();

  async function put(id: string | null, name: string) {
    setBusy(true);
    const { moved, error } = await moveCopies([copy], id);
    invalidate();
    if (error) {
      setBusy(false);
      return toast(errorText(error, t), { kind: 'error' });
    }
    onClose();
    toast(id ? t('locations.placed.one', { n: 1, place: name }) : t('bookPage.unplaced'), {
      action: {
        label: t('common.undo'),
        onAction: () =>
          void moveCopies(moved, copy.locationId).then((back) => {
            invalidate();
            if (back.error) toast(errorText(back.error, t), { kind: 'error' });
          }),
      },
    });
  }

  const place = (id: string | null, label: string, name = label) => (
    <button
      key={id ?? 'none'}
      type="button"
      className={`btn ${id === copy.locationId ? 'primary' : ''}`}
      aria-current={id === copy.locationId || undefined}
      disabled={busy || id === copy.locationId}
      onClick={() => void put(id, name)}
    >
      {label}
    </button>
  );

  return (
    <Modal title={t('bookPage.moveTitle', { title })} onClose={onClose}>
      {tree.isPending ? (
        <LoadingState />
      ) : tree.isError ? (
        <ErrorState error={tree.error} onRetry={() => void tree.refetch()} />
      ) : (
        <div className="places">
          {!rooms.length && <p className="muted">{t('copy.noLocationsYet')}</p>}
          {rooms.map((r) => (
            <section key={r.loc.id}>
              <h3>{r.loc.name}</h3>
              {r.furniture.map((f) => (
                <div key={f.loc.id} className="places-row" role="group" aria-label={f.loc.name}>
                  {!f.isRoom && f.boards.some((b) => b.label) && <span className="muted">{f.loc.name}</span>}
                  {f.boards.map((b) =>
                    place(
                      b.loc.id,
                      b.label || (f.boards.length > 1 ? t('bookPage.onItself') : f.loc.name),
                      b.loc.name,
                    ),
                  )}
                </div>
              ))}
            </section>
          ))}
          {copy.locationId && place(null, t('copy.noLocation'))}
        </div>
      )}
    </Modal>
  );
}
