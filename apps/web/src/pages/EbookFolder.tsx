/** Choosing the Google Drive folder of the ebooks, changing it and disconnecting it. */
import { useState, type FormEvent } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import type { EbookSource } from '@openlibrary/contracts/client';
import { api, errorText } from '../api';
import { Modal } from '../components/dialog';
import { useToast } from '../components/snackbar';
import { BusyLabel, EmptyState, ErrorState, LoadingState } from '../components/states';
import { Banner, Icon } from '../components/ui';
import { fmtAgo } from '../lib/format';
import { invalidateEbooks, keys } from '../lib/queries';
import { useI18n } from '../i18n';

/** Three steps: copy the address, share the folder with it, choose the folder. */
export function ConnectEbooks({ source, onDone }: { source: EbookSource; onDone?: () => void }) {
  const { t } = useI18n();
  const qc = useQueryClient();
  const toast = useToast();
  const [link, setLink] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const folders = useQuery({ queryKey: keys.ebookFolders, queryFn: api.ebookFolders, retry: false });

  async function connect(folder: string) {
    setBusy(true);
    setError('');
    try {
      qc.setQueryData(keys.ebookSource, await api.connectEbooks({ folder }));
      onDone?.();
    } catch (e) {
      setError(errorText(e, t));
    } finally {
      setBusy(false);
    }
  }

  async function copy() {
    try {
      await navigator.clipboard.writeText(source.email ?? '');
      toast(t('ebooks.connect.copied'));
    } catch {
      toast(t('ebooks.connect.copyFailed'), { kind: 'error' });
    }
  }

  function submit(e: FormEvent) {
    e.preventDefault();
    if (link.trim()) void connect(link.trim());
  }

  return (
    <ol className="steps">
      <li>
        <b>{t('ebooks.connect.step1')}</b>
        <div className="copy-line">
          <code>{source.email}</code>
          <button type="button" className="btn sm" onClick={() => void copy()}>
            {t('ebooks.connect.copy')}
          </button>
        </div>
      </li>
      <li>
        <b>{t('ebooks.connect.step2')}</b>
        <p className="muted">{t('ebooks.connect.step2Text')}</p>
      </li>
      <li>
        <b>{t('ebooks.connect.step3')}</b>
        {!!folders.data?.items.length && (
          <div className="chips">
            {folders.data.items.map((f) => (
              <button
                key={f.id}
                type="button"
                className="chip-btn"
                disabled={busy}
                onClick={() => void connect(f.id)}
              >
                <Icon name="folder" size={16} /> {f.name}
              </button>
            ))}
          </div>
        )}
        <p className="muted">
          {folders.isError
            ? errorText(folders.error, t)
            : t(folders.data?.items.length ? 'ebooks.connect.orPaste' : 'ebooks.connect.noneYet')}{' '}
          <button
            type="button"
            className="btn ghost sm"
            disabled={folders.isFetching}
            onClick={() => void folders.refetch()}
          >
            {t('ebooks.connect.lookAgain')}
          </button>
        </p>
        <form className="copy-line" onSubmit={submit}>
          <input
            type="url"
            aria-label={t('ebooks.connect.link')}
            placeholder="https://drive.google.com/drive/folders/…"
            value={link}
            onChange={(e) => setLink(e.target.value)}
          />
          <button className="btn primary" disabled={busy || !link.trim()}>
            <BusyLabel busy={busy} busyText={t('ebooks.connect.connecting')}>
              {t('ebooks.connect.use')}
            </BusyLabel>
          </button>
        </form>
        {error && <Banner kind="err">{error}</Banner>}
      </li>
    </ol>
  );
}

/** Where the list comes from. It asks more often while something changes on the server. */
export const useEbookSource = () =>
  useQuery({
    queryKey: keys.ebookSource,
    queryFn: api.ebookSource,
    refetchInterval: (q) => (q.state.data?.scanning ? 1500 : q.state.data?.unread ? 5000 : 60_000),
  });

/** Settings → Ebooks: the folder, how the list is, and the covers that come from OpenReader. */
export function EbookFolder() {
  const { t } = useI18n();
  const qc = useQueryClient();
  const toast = useToast();
  const source = useEbookSource();
  const [changing, setChanging] = useState(false);
  const [disconnecting, setDisconnecting] = useState(false);
  const s = source.data;

  async function scan() {
    try {
      qc.setQueryData(keys.ebookSource, await api.scanEbooks());
    } catch (e) {
      toast(errorText(e, t), { kind: 'error' });
    }
  }

  return (
    <>
      <div className="vh">
        <h1 tabIndex={-1}>{t('nav.ebooks')}</h1>
      </div>
      {source.isPending && <LoadingState />}
      {source.isError && !s && <ErrorState error={source.error} onRetry={() => void source.refetch()} />}
      {s && !s.available && !s.folder && (
        <EmptyState icon="key" title={t('ebooks.notAvailable')} text={t('ebooks.notAvailableText')} />
      )}
      {s && (s.available || s.folder) && (
        <div className="stack">
          {!s.available && <Banner kind="warn">{t('ebooks.notAvailableText')}</Banner>}
          {s.lastError && !s.scanning && <Banner kind="err">{s.lastError}</Banner>}
          {!s.folder && s.total > 0 && <Banner kind="info">{t('ebooks.notConnected')}</Banner>}
          <section className="panel">
            <h2>
              {s.folder ? (
                <a href={s.folder.link} target="_blank" rel="noreferrer">
                  {s.folder.name}
                </a>
              ) : (
                t('ebooks.connectTitle')
              )}
            </h2>
            {s.folder && (
              <>
                {s.email && <p className="muted">{t('ebooks.folderHint', { email: s.email })}</p>}
                <dl className="facts">
                  <div>
                    <dt>{t('ebooks.listed')}</dt>
                    <dd>{s.total - s.hidden}</dd>
                  </div>
                  <div>
                    <dt>{t('ebooks.hidden')}</dt>
                    <dd>{s.hidden}</dd>
                  </div>
                  <div>
                    <dt>{t('ebooks.lastLook')}</dt>
                    <dd>{s.lastScanAt ? fmtAgo(s.lastScanAt) : '—'}</dd>
                  </div>
                </dl>
                <div className="actions tight">
                  <button
                    type="button"
                    className="btn primary"
                    disabled={s.scanning || !s.available}
                    onClick={() => void scan()}
                  >
                    <BusyLabel busy={s.scanning} busyText={t('ebooks.refreshing')}>
                      {t('ebooks.refresh')}
                    </BusyLabel>
                  </button>
                  {s.available && (
                    <button
                      type="button"
                      className="btn"
                      aria-expanded={changing}
                      onClick={() => setChanging(!changing)}
                    >
                      {t('ebooks.changeFolder')}
                    </button>
                  )}
                  <button type="button" className="btn ghost danger" onClick={() => setDisconnecting(true)}>
                    {t('ebooks.disconnect')}
                  </button>
                </div>
              </>
            )}
            {(changing || !s.folder) && <ConnectEbooks source={s} onDone={() => setChanging(false)} />}
          </section>
          {s.folder && (s.openReader || s.email) && (
            <section className="panel">
              <h2>{t('ebooks.openReader.title')}</h2>
              <p className="muted">
                {s.openReader
                  ? t(
                      s.openReader.covers === 1
                        ? 'ebooks.openReader.count.one'
                        : 'ebooks.openReader.count.other',
                      { n: s.openReader.covers },
                    )
                  : t('ebooks.openReader.hint', { email: s.email ?? '' })}
              </p>
            </section>
          )}
        </div>
      )}
      {disconnecting && <Disconnect onClose={() => setDisconnecting(false)} />}
    </>
  );
}

function Disconnect({ onClose }: { onClose: () => void }) {
  const { t } = useI18n();
  const qc = useQueryClient();
  const toast = useToast();
  const [busy, setBusy] = useState(false);

  async function disconnect(list: 'keep' | 'delete') {
    setBusy(true);
    try {
      qc.setQueryData(keys.ebookSource, await api.disconnectEbooks(list));
      invalidateEbooks(qc);
      toast(t('ebooks.disconnected'));
      onClose();
    } catch (e) {
      toast(errorText(e, t), { kind: 'error' });
      setBusy(false);
    }
  }

  return (
    <Modal
      title={t('ebooks.disconnectTitle')}
      onClose={onClose}
      alert
      footer={
        <>
          <button type="button" className="btn ghost" onClick={onClose}>
            {t('common.cancel')}
          </button>
          <button className="btn danger" disabled={busy} onClick={() => void disconnect('delete')}>
            {t('ebooks.deleteList')}
          </button>
          <button className="btn" data-autofocus disabled={busy} onClick={() => void disconnect('keep')}>
            {t('ebooks.keepList')}
          </button>
        </>
      }
    >
      <p>{t('ebooks.disconnectText')}</p>
    </Modal>
  );
}
