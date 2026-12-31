/** The dialogs of the locations page: create, edit or move a location, and delete one with what is inside. */
import { useId, useState, type FormEvent } from 'react';
import { LOCATION_KINDS, type LocationKind } from '@openlibrary/contracts/client';
import { api, errorText } from '../api';
import { ConfirmDialog, DialogCancel, Modal } from '../components/dialog';
import { useFieldError } from '../components/fields';
import { useToast } from '../components/snackbar';
import { BusyLabel } from '../components/states';
import { Banner } from '../components/ui';
import { deletePlace, subtreeOf, type Place } from '../lib/places';
import { useInvalidate } from '../lib/queries';
import { useI18n } from '../i18n';

const DEFAULT_SHELVES = 4;
const MAX_SHELVES = 12;
const NEW_TITLES = {
  room: 'locations.newRoom',
  bookcase: 'locations.newFurniture',
  shelf: 'locations.newShelf',
} as const;

export type Editing =
  { kind: 'create'; as: 'room' | 'bookcase' | 'shelf'; parent: Place | null } | { kind: 'edit'; loc: Place };

export function LocationEditor({
  editing,
  all,
  onClose,
  onSaved,
}: {
  editing: Editing;
  all: Place[];
  onClose: () => void;
  onSaved: () => void;
}) {
  const { t } = useI18n();
  const isEdit = editing.kind === 'edit';
  const base = isEdit ? editing.loc : null;
  const [name, setName] = useState(base?.name ?? '');
  const [kind, setKind] = useState<LocationKind>(
    base?.kind ?? (editing.kind === 'create' ? editing.as : 'other'),
  );
  const [parentId, setParentId] = useState<string>(
    isEdit ? (base!.parentId ?? '') : editing.kind === 'create' ? (editing.parent?.id ?? '') : '',
  );
  // A new piece of furniture is drawn with its shelves; they can be renamed, added or deleted later.
  const withShelves = !isEdit && kind === 'bookcase';
  const [shelves, setShelves] = useState(DEFAULT_SHELVES);
  const [error, setError] = useState<string | null>(null);
  const [nameInvalid, setNameInvalid] = useState(false);
  const [busy, setBusy] = useState(false);
  const nameError = useFieldError(nameInvalid ? error : null);
  const nameId = useId();
  const invalidate = useInvalidate();
  const toast = useToast();
  const initialKind = useState(kind)[0];
  const initialParent = useState(parentId)[0];
  const dirty =
    name !== (base?.name ?? '') ||
    kind !== initialKind ||
    parentId !== initialParent ||
    (withShelves && shelves !== DEFAULT_SHELVES);
  // When moving, the location itself and its descendants cannot be chosen as the parent.
  const forbidden = base ? subtreeOf(all, base.id) : new Set<string>();

  async function submit(e: FormEvent) {
    e.preventDefault();
    setNameInvalid(false);
    if (!name.trim()) {
      setError(t('validation.nameRequired'));
      setNameInvalid(true);
      document.getElementById(nameId)?.focus();
      return;
    }
    setBusy(true);
    try {
      if (isEdit) {
        const fields: Record<string, unknown> = {};
        if (name.trim() !== base!.name) fields.name = name.trim();
        if (kind !== base!.kind) fields.kind = kind;
        if ((parentId || null) !== base!.parentId) fields.parentId = parentId || null;
        if (Object.keys(fields).length)
          await api.patchLocation(base!.id, { baseVersion: base!.version, fields });
        invalidate();
        toast(t('locations.updated'));
        onSaved();
      } else {
        const before = new Set(all.map((l) => l.id));
        const tree = await api.createLocation({ parentId: parentId || null, name: name.trim(), kind });
        const created = tree.items.find((l) => !before.has(l.id));
        try {
          for (let n = 1; created && withShelves && n <= shelves; n++)
            await api.createLocation({
              parentId: created.id,
              name: t('locations.shelfName', { n }),
              kind: 'shelf',
            });
        } finally {
          // The furniture exists even when a shelf failed: it must show.
          invalidate();
        }
        toast(t('locations.created', { name: name.trim() }));
        onSaved();
      }
    } catch (err) {
      setError(errorText(err, t));
    } finally {
      setBusy(false);
    }
  }

  return (
    <Modal
      title={isEdit ? t('locations.editTitle', { name: base!.name }) : t(NEW_TITLES[editing.as])}
      onClose={onClose}
      dirty={dirty}
      footer={
        <>
          <DialogCancel>{t('common.cancel')}</DialogCancel>
          <button className="btn primary" form="loc-form" disabled={busy}>
            <BusyLabel busy={busy} busyText={t('common.saving')}>
              {t('common.save')}
            </BusyLabel>
          </button>
        </>
      }
    >
      <form id="loc-form" className="fgrid" onSubmit={submit} noValidate>
        <label className="span2">
          {t('locations.name')}
          <input
            id={nameId}
            value={name}
            onChange={(e) => setName(e.target.value)}
            placeholder={t('locations.namePlaceholder')}
            {...nameError.props}
          />
          {nameError.message}
        </label>
        <label>
          {t('locations.kind')}
          <select value={kind} onChange={(e) => setKind(e.target.value as LocationKind)}>
            {LOCATION_KINDS.map((k) => (
              <option key={k} value={k}>
                {t(`locationKind.${k}`)}
              </option>
            ))}
          </select>
        </label>
        <label>
          {t('locations.inside')}
          <select value={parentId} onChange={(e) => setParentId(e.target.value)}>
            <option value="">{t('locations.noParent')}</option>
            {all
              .filter((l) => !forbidden.has(l.id))
              .map((l) => (
                <option key={l.id} value={l.id}>
                  {l.path.join(' › ')}
                </option>
              ))}
          </select>
        </label>
        {withShelves && (
          <label>
            {t('locations.shelves')}
            <select value={shelves} onChange={(e) => setShelves(Number(e.target.value))}>
              {Array.from({ length: MAX_SHELVES + 1 }, (_, n) => (
                <option key={n} value={n}>
                  {n || t('locations.noShelves')}
                </option>
              ))}
            </select>
          </label>
        )}
        {error && (
          <div className="span2">
            <Banner kind="err">{error}</Banner>
          </div>
        )}
      </form>
    </Modal>
  );
}

/** With books inside, it first asks where they go; the places inside are deleted with it. */
export function DeleteLocation({ loc, all, onClose }: { loc: Place; all: Place[]; onClose: () => void }) {
  const { t } = useI18n();
  const [moveTo, setMoveTo] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const invalidate = useInvalidate();
  const toast = useToast();
  const inside = subtreeOf(all, loc.id);
  const n = loc.copyCount;

  async function remove() {
    setBusy(true);
    setError(null);
    try {
      await deletePlace(all, loc.id, moveTo || null);
      toast(t('locations.deleted'));
      onClose();
    } catch (e) {
      setError(errorText(e, t));
      setBusy(false);
    } finally {
      // Part of it may be done even when it failed.
      invalidate();
    }
  }

  return (
    <ConfirmDialog
      title={t('locations.deleteConfirm', { name: loc.name })}
      confirmLabel={t('common.delete')}
      busy={busy}
      onCancel={onClose}
      onConfirm={() => void remove()}
      text={
        <>
          {inside.size > 1
            ? t(inside.size === 2 ? 'locations.contentsDeleted.one' : 'locations.contentsDeleted.other', {
                n: inside.size - 1,
              })
            : t('locations.deleteAlone')}
          {n > 0 && (
            <label className="delete-move">
              {t(n === 1 ? 'locations.contentsMove.one' : 'locations.contentsMove.other', { n })}
              <select value={moveTo} disabled={busy} onChange={(e) => setMoveTo(e.target.value)}>
                <option value="">{t('locations.leaveUnplaced')}</option>
                {all
                  .filter((l) => !inside.has(l.id))
                  .map((l) => (
                    <option key={l.id} value={l.id}>
                      {l.path.join(' › ')}
                    </option>
                  ))}
              </select>
            </label>
          )}
          {error && (
            <span className="err" role="alert">
              {error}
            </span>
          )}
        </>
      }
    />
  );
}
