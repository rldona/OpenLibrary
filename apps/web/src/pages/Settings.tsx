import { useRef, useState, type FormEvent, type KeyboardEvent } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { LANGS, PASSWORD_MIN_LENGTH, type Device } from '@openlibrary/contracts/client';
import { api, errorText } from '../api';
import { SIGN_OUT_FLUSH_MS, useSnackbar } from '../components/snackbar';
import { ConfirmDialog, DialogCancel, Modal } from '../components/dialog';
import { Link } from '../components/link';
import { Segmented } from '../components/segmented';
import { Icon } from '../components/ui';
import { BusyLabel, ErrorState, LoadingState } from '../components/states';
import { fmtDateTime } from '../lib/format';
import { useNavMode } from '../lib/media';
import { setTheme, THEMES, useTheme } from '../lib/theme';
import { LANG_NAMES, useI18n } from '../i18n';
import { Covers } from './Covers';
import { Data } from './Data';
import { EbookFolder } from './EbookFolder';
import { PasskeysSection } from './Passkeys';

/** The sections, in order. Covers and "Backups and transfers" keep the addresses they had as pages. */
export const SETTINGS = [
  { id: 'general', to: '/settings/general', label: 'settings.general', hint: 'settings.generalHint' },
  { id: 'covers', to: '/covers', label: 'nav.covers', hint: 'settings.coversHint' },
  { id: 'ebooks', to: '/settings/ebooks', label: 'nav.ebooks', hint: 'settings.ebooksHint' },
  { id: 'data', to: '/data', label: 'settings.data', hint: 'settings.dataHint' },
  { id: 'access', to: '/settings/access', label: 'settings.access', hint: 'settings.accessHint' },
] as const;
export type SettingsSection = (typeof SETTINGS)[number]['id'];

/** The section of an address; none on `/settings` itself, which on a phone is the list of sections. */
export const settingsSectionOf = (path: string): SettingsSection | undefined =>
  SETTINGS.find((s) => path === s.to)?.id;

/**
 * Settings: the list of sections next to the open one; on a phone, one or the other.
 */
export function Settings({
  section,
  onLogout,
  onSignOut,
}: {
  section: SettingsSection | undefined;
  /** The session is gone (revoked here): back to the sign-in screen. */
  onLogout: () => void;
  /** Signs out of this browser. */
  onSignOut: () => void;
}) {
  const { t } = useI18n();
  const wide = useNavMode() === 'top';
  const open = section ?? (wide ? 'general' : undefined);
  return (
    <div className="settings">
      {(wide || !open) && (
        <div className="settings-nav">
          {/* The open section has the page's heading. */}
          {open ? (
            <p className="settings-title">{t('nav.settings')}</p>
          ) : (
            <h1 tabIndex={-1}>{t('nav.settings')}</h1>
          )}
          <nav aria-label={t('nav.settings')}>
            {SETTINGS.map((s) => (
              <Link
                key={s.id}
                to={s.to}
                className={s.id === open ? 'on' : ''}
                aria-current={s.id === open ? 'page' : undefined}
              >
                <b>{t(s.label)}</b>
                <small>{t(s.hint)}</small>
              </Link>
            ))}
          </nav>
          <button type="button" className="btn ghost danger" onClick={onSignOut}>
            <Icon name="logout" size={16} /> {t('nav.logout')}
          </button>
        </div>
      )}
      {open && (
        <div className="settings-section">
          {!wide && (
            <Link to="/settings" className="btn ghost settings-back">
              <Icon name="back" size={18} /> {t('nav.settings')}
            </Link>
          )}
          {open === 'general' && <General />}
          {open === 'covers' && <Covers />}
          {open === 'ebooks' && <EbookFolder />}
          {open === 'data' && <Data />}
          {open === 'access' && <Access onLogout={onLogout} />}
        </div>
      )}
    </div>
  );
}

function General() {
  const { t } = useI18n();
  const health = useQuery({ queryKey: ['health'], queryFn: api.health });
  const theme = useTheme();
  return (
    <>
      <div className="vh">
        <h1 tabIndex={-1}>{t('settings.general')}</h1>
      </div>
      <div className="stack">
        <section className="panel">
          <h2>{t('settings.theme')}</h2>
          <p className="muted">{t('settings.themeHint')}</p>
          <Segmented
            label={t('settings.theme')}
            className="dense"
            options={THEMES.map((value) => ({ value, label: t(`settings.theme.${value}`) }))}
            value={theme}
            onChange={setTheme}
          />
        </section>

        <section className="panel">
          <h2>{t('settings.language')}</h2>
          <p className="muted">{t('settings.languageHint')}</p>
          <LanguageRadios />
        </section>

        <section className="panel">
          <h2>{t('settings.server')}</h2>
          {health.isPending && <LoadingState compact />}
          {health.isError && (
            <ErrorState compact error={health.error} onRetry={() => void health.refetch()} />
          )}
          {health.data && (
            <dl className="facts">
              <div>
                <dt>{t('settings.status')}</dt>
                <dd>{t('settings.online')}</dd>
              </div>
              <div>
                <dt>{t('settings.version')}</dt>
                <dd>{health.data.version}</dd>
              </div>
              <div>
                <dt>{t('settings.serverTime')}</dt>
                <dd>{fmtDateTime(health.data.time)}</dd>
              </div>
              <div>
                <dt>{t('settings.epoch')}</dt>
                <dd className="mono">{health.data.epoch.slice(0, 8)}</dd>
              </div>
            </dl>
          )}
        </section>
      </div>
    </>
  );
}

/** Who can get in: passkeys, the sessions open and the password. */
function Access({ onLogout }: { onLogout: () => void }) {
  const { t } = useI18n();
  const [changing, setChanging] = useState(false);
  return (
    <>
      <div className="vh">
        <h1 tabIndex={-1}>{t('settings.access')}</h1>
      </div>
      <div className="stack">
        <PasskeysSection />
        <Sessions onLogout={onLogout} />
        <section className="panel">
          <h2>{t('login.password')}</h2>
          <p className="muted">{t('settings.passwordHint')}</p>
          <div className="actions tight">
            <button type="button" className="btn" onClick={() => setChanging(true)}>
              {t('settings.changePassword')}
            </button>
          </div>
        </section>
      </div>
      {changing && <ChangePassword onClose={() => setChanging(false)} />}
    </>
  );
}

function Sessions({ onLogout }: { onLogout: () => void }) {
  const { t } = useI18n();
  const qc = useQueryClient();
  const { show: toast, flush } = useSnackbar();
  const devices = useQuery({ queryKey: ['devices'], queryFn: api.devices });
  const [revoking, setRevoking] = useState<Device | null>(null);
  const nameOf = (d: Device) => (d.kind === 'web' ? t('settings.browser') : d.name);

  /** Irreversible (that device has to sign in again): asked for with a destructive dialog. */
  async function revoke(d: Device) {
    setRevoking(null);
    const name = nameOf(d);
    try {
      // Revoking this very session signs it out: pending deletions go first, while it is still valid.
      if (d.current) await flush({ timeoutMs: SIGN_OUT_FLUSH_MS });
      await api.revoke(d.id);
      if (d.current) return onLogout();
      void qc.invalidateQueries({ queryKey: ['devices'] });
      toast(t('settings.revoked', { name }));
    } catch (e) {
      toast(errorText(e, t), { kind: 'error' });
    }
  }

  return (
    <section className="panel">
      <h2>{t('settings.sessions')}</h2>
      <p className="muted">{t('settings.sessionsHint')}</p>
      {devices.isPending && <LoadingState compact />}
      {devices.isError && <ErrorState compact error={devices.error} onRetry={() => void devices.refetch()} />}
      <ul className="list">
        {devices.data?.items.map((d) => (
          <li key={d.id}>
            <div>
              <b>{nameOf(d)}</b>{' '}
              {d.current && <span className="badge accent">{t('settings.thisSession')}</span>}
              <div className="muted small">
                {d.kind === 'device' && `${t('settings.device', { platform: d.platform })} · `}
                {t('settings.created', { date: fmtDateTime(d.createdAt) })} ·{' '}
                {t('settings.lastUsed', { date: fmtDateTime(d.lastSeenAt) })}
              </div>
            </div>
            <button type="button" className="btn sm ghost danger" onClick={() => setRevoking(d)}>
              {t('settings.revoke')}
            </button>
          </li>
        ))}
      </ul>
      {revoking && (
        <ConfirmDialog
          title={t('settings.revokeTitle', { name: nameOf(revoking) })}
          text={t('settings.revokeText')}
          confirmLabel={t('settings.revoke')}
          onCancel={() => setRevoking(null)}
          onConfirm={() => void revoke(revoking)}
        />
      )}
    </section>
  );
}

/** The interface language as a radio group: one tab stop, the arrow keys move and select. */
function LanguageRadios() {
  const { t, lang, setLang } = useI18n();
  const group = useRef<HTMLDivElement>(null);
  function onKeyDown(e: KeyboardEvent) {
    const step =
      e.key === 'ArrowRight' || e.key === 'ArrowDown'
        ? 1
        : e.key === 'ArrowLeft' || e.key === 'ArrowUp'
          ? -1
          : 0;
    if (!step) return;
    e.preventDefault();
    const next = LANGS[(LANGS.indexOf(lang) + step + LANGS.length) % LANGS.length]!;
    setLang(next);
    group.current?.querySelector<HTMLElement>(`[data-lang="${next}"]`)?.focus();
  }
  return (
    <div
      className="seg"
      role="radiogroup"
      aria-label={t('settings.language')}
      ref={group}
      onKeyDown={onKeyDown}
    >
      {LANGS.map((l) => (
        <button
          key={l}
          data-lang={l}
          role="radio"
          aria-checked={l === lang}
          tabIndex={l === lang ? 0 : -1}
          className={l === lang ? 'on' : ''}
          onClick={() => setLang(l)}
        >
          {LANG_NAMES[l]}
        </button>
      ))}
    </div>
  );
}

function ChangePassword({ onClose }: { onClose: () => void }) {
  const { t } = useI18n();
  const qc = useQueryClient();
  const { show: toast } = useSnackbar();
  const [current, setCurrent] = useState('');
  const [next, setNext] = useState('');
  const [repeat, setRepeat] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function submit(e: FormEvent) {
    e.preventDefault();
    if (next !== repeat) return setError(t('settings.passwordsDiffer'));
    setBusy(true);
    setError(null);
    try {
      await api.changePassword({ current, next });
      void qc.invalidateQueries({ queryKey: ['devices'] });
      toast(t('settings.passwordChanged'));
      onClose();
    } catch (err) {
      setError(errorText(err, t));
      setBusy(false);
    }
  }

  const field = (label: string, value: string, set: (v: string) => void, isNew: boolean) => (
    <label>
      {label}
      <input
        type="password"
        autoComplete={isNew ? 'new-password' : 'current-password'}
        minLength={isNew ? PASSWORD_MIN_LENGTH : undefined}
        required
        value={value}
        onChange={(e) => set(e.target.value)}
      />
    </label>
  );
  return (
    <Modal
      title={t('settings.changePassword')}
      onClose={onClose}
      dirty={!!(current || next || repeat)}
      footer={
        <>
          <DialogCancel>{t('common.cancel')}</DialogCancel>
          <button type="submit" form="change-password" className="btn primary" disabled={busy}>
            <BusyLabel busy={busy} busyText={t('common.saving')}>
              {t('settings.changePassword')}
            </BusyLabel>
          </button>
        </>
      }
    >
      <form id="change-password" className="stack" onSubmit={submit}>
        {field(t('settings.currentPassword'), current, setCurrent, false)}
        {field(t('settings.newPassword', { min: PASSWORD_MIN_LENGTH }), next, setNext, true)}
        {field(t('settings.repeatPassword'), repeat, setRepeat, true)}
        {/* Always in the page, so the result is announced when it appears. */}
        <div role="status">{error && <p className="err">{error}</p>}</div>
      </form>
    </Modal>
  );
}
