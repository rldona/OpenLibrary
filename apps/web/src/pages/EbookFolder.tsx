/** Choosing the Google Drive folder of the ebooks, changing it and disconnecting it. */
import { useState, type FormEvent } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import type { EbookSource } from '@openlibrary/contracts/client';
import { api, errorText } from '../api';
import { Modal } from '../components/dialog';
import { useToast } from '../components/snackbar';
import { BusyLabel } from '../components/states';
import { Banner, Icon } from '../components/ui';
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

export function EbookFolderDialog({ source, onClose }: { source: EbookSource; onClose: () => void }) {
  const { t } = useI18n();
  const qc = useQueryClient();
  const toast = useToast();
  const [step, setStep] = useState<'show' | 'connect' | 'disconnect'>(source.folder ? 'show' : 'connect');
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

  if (step === 'disconnect')
    return (
      <Modal
        key="disconnect"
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

  return (
    <Modal key="folder" title={t('ebooks.folderTitle')} onClose={onClose}>
      {step === 'show' && source.folder ? (
        <>
          <p>
            <a href={source.folder.link} target="_blank" rel="noreferrer">
              {source.folder.name}
            </a>
          </p>
          <p className="muted">{t('ebooks.folderHint', { email: source.email ?? '' })}</p>
          <h3>{t('ebooks.openReader.title')}</h3>
          <p className="muted">
            {source.openReader
              ? t(
                  source.openReader.covers === 1
                    ? 'ebooks.openReader.count.one'
                    : 'ebooks.openReader.count.other',
                  { n: source.openReader.covers },
                )
              : t('ebooks.openReader.hint', { email: source.email ?? '' })}
          </p>
          <div className="actions">
            <button className="btn" onClick={() => setStep('connect')}>
              {t('ebooks.changeFolder')}
            </button>
            <button className="btn ghost danger" onClick={() => setStep('disconnect')}>
              {t('ebooks.disconnect')}
            </button>
          </div>
        </>
      ) : source.available ? (
        <ConnectEbooks source={source} onDone={onClose} />
      ) : (
        <p>{t('ebooks.notAvailableText')}</p>
      )}
    </Modal>
  );
}
