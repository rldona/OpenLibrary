import { useEffect, useId, useRef, useState } from 'react';
import { useI18n } from '../i18n';
import { BusyLabel } from './states';
import { Icon } from './ui';

/** Notes with an explicit save. `onSave` says whether it worked: if not, what was typed stays. */
export function Notes({
  label,
  empty,
  value,
  onSave,
}: {
  label: string;
  /** Said when there are none. */
  empty: string;
  value: string;
  onSave: (text: string) => Promise<boolean>;
}) {
  const { t } = useI18n();
  const id = useId();
  const [editing, setEditing] = useState(false);
  const [notes, setNotes] = useState(value);
  const [saving, setSaving] = useState(false);
  const [saved, setSaved] = useState(false);
  // Leaving the notes editor puts the focus back on "Edit notes", where it started.
  const editButton = useRef<HTMLButtonElement>(null);
  const wasEditing = useRef(false);
  useEffect(() => {
    if (wasEditing.current && !editing) editButton.current?.focus();
    wasEditing.current = editing;
  }, [editing]);
  // "Saved" is said once and fades after a while.
  useEffect(() => {
    if (!saved) return;
    const timer = window.setTimeout(() => setSaved(false), 4000);
    return () => clearTimeout(timer);
  }, [saved]);

  async function save() {
    const text = notes.trim();
    if (text === value) return setEditing(false);
    setSaving(true);
    const ok = await onSave(text);
    setSaving(false);
    if (ok) {
      setEditing(false);
      setSaved(true);
    }
  }

  return (
    <div className="reading-notes">
      <span className="kv-label" id={id}>
        {label}
      </span>
      {editing ? (
        <form
          onSubmit={(e) => {
            e.preventDefault();
            void save();
          }}
        >
          <textarea
            rows={3}
            maxLength={5000}
            aria-labelledby={id}
            value={notes}
            autoFocus
            onChange={(e) => setNotes(e.target.value)}
          />
          <div className="actions">
            <button className="btn sm primary" disabled={saving}>
              <BusyLabel busy={saving} busyText={t('common.saving')}>
                {t('common.save')}
              </BusyLabel>
            </button>
            <button
              type="button"
              className="btn sm ghost"
              onClick={() => {
                setNotes(value);
                setEditing(false);
              }}
            >
              {t('common.cancel')}
            </button>
          </div>
        </form>
      ) : (
        <div className="notes-view">
          <p className={value ? 'note' : 'muted small'}>{value || empty}</p>
          <button
            ref={editButton}
            type="button"
            className="btn sm"
            onClick={() => {
              setNotes(value);
              setSaved(false);
              setEditing(true);
            }}
          >
            <Icon name="edit" size={15} /> {t('reading.editNotes')}
          </button>
        </div>
      )}
      <span role="status" className="ok small">
        {saved && (
          <>
            <Icon name="check" size={14} /> {t('reading.notesSaved')}
          </>
        )}
      </span>
    </div>
  );
}
