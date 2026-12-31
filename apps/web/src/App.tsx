import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import type { CopyDTO, EditionDTO, WorkDTO } from '@openlibrary/contracts/client';
import { api, ApiError, errorText } from './api';
import { Gate } from './components/gate';
import { Icon } from './components/ui';
import { Brand, MainNav, SettingsLink, type View } from './components/nav';
import { SearchBox } from './components/search';
import { useNavMode } from './lib/media';
import { SIGN_OUT_FLUSH_MS, useSnackbar } from './components/snackbar';
import { useDocumentTitle } from './lib/title';
import { navigate, setParams, useLocation } from './lib/router';
import { useI18n } from './i18n';
import { Library } from './pages/Library';
import { SETTINGS, settingsSectionOf } from './lib/settings';
import { preloadAll } from './lib/lazy';
import { BookForm, BookPage, CopyForm, Ebooks, Locations, Login, Settings, Stats, Wishlist } from './pages';
import type { BookForm as BookFormType } from './pages/BookForm';
import type { CopyMode } from './pages/CopyForm';

/**
 * Whether this browser was signed in on the last visit. Then the app is drawn and asks for its books without
 * waiting to know if it still is: if not, the first answer leads to the sign-in screen.
 */
const SIGNED_IN = 'ol.signed-in';
const signedIn = {
  get: () => {
    try {
      return localStorage.getItem(SIGNED_IN) === '1';
    } catch {
      return false;
    }
  },
  set: (on: boolean) => {
    try {
      if (on) localStorage.setItem(SIGNED_IN, '1');
      else localStorage.removeItem(SIGNED_IN);
    } catch {
      // Storage unavailable: every visit asks first.
    }
  },
};

type State = { phase: 'loading' } | { phase: 'anon' } | { phase: 'in' } | { phase: 'down'; message: string };

export function App() {
  const { t } = useI18n();
  const [state, setState] = useState<State>(() => ({ phase: signedIn.get() ? 'in' : 'loading' }));
  const qc = useQueryClient();

  const refresh = useCallback(async () => {
    try {
      await api.me();
      signedIn.set(true);
      setState({ phase: 'in' });
    } catch (e) {
      if (e instanceof ApiError && e.status === 401) {
        signedIn.set(false);
        void Login.preload();
        // What was asked for meanwhile was refused: it must not count as an expired session after signing in.
        qc.clear();
        setState({ phase: 'anon' });
      } else setState({ phase: 'down', message: errorText(e, t) });
    }
    // Only on mount / retry; the message language is not worth a re-check.
  }, [qc]);
  useEffect(() => {
    void refresh();
  }, [refresh]);

  const logout = useCallback(() => {
    qc.clear();
    signedIn.set(false);
    // Signing out always leaves the app at the library, not at the page that was open.
    navigate('/');
    setState({ phase: 'anon' });
  }, [qc]);

  if (state.phase === 'loading') return <p className="muted center pad">{t('common.loading')}</p>;
  if (state.phase === 'down')
    return (
      <Gate>
        <h1>{t('app.serverDown')}</h1>
        <p className="muted">{state.message}</p>
        <button className="btn primary" onClick={() => void refresh()}>
          {t('common.retry')}
        </button>
      </Gate>
    );
  if (state.phase === 'anon')
    return (
      <Login
        onDone={() => {
          navigate('/');
          signedIn.set(true);
          setState({ phase: 'in' });
        }}
      />
    );
  return <Shell onLogout={logout} />;
}

type Dialog =
  | { kind: 'book'; mode: Parameters<typeof BookFormType>[0]['mode'] }
  | { kind: 'copy'; mode: CopyMode }
  | null;

function Shell({ onLogout }: { onLogout: () => void }) {
  const { t } = useI18n();
  const { path, params } = useLocation();
  const [dialog, setDialog] = useState<Dialog>(null);
  const mode = useNavMode();
  const view: View = path.startsWith('/ebooks')
    ? 'ebooks'
    : path.startsWith('/locations')
      ? 'locations'
      : path.startsWith('/wishlist')
        ? 'wishlist'
        : path.startsWith('/stats')
          ? 'stats'
          : path.startsWith('/covers')
            ? 'covers'
            : path.startsWith('/data')
              ? 'data'
              : path.startsWith('/settings')
                ? 'settings'
                : 'library';
  // A book opens over the view, which waits hidden as it was: its pages loaded, its filters and its scroll.
  const book = params.get('book');
  const content = useBookOver(book);
  const [viewUsed, setViewUsed] = useState(!book);
  if (!book && !viewUsed) setViewUsed(true);
  const searchesHere = !book && (view === 'library' || view === 'covers' || view === 'ebooks');
  // Covers and "Backups and transfers" are sections of Settings with an address of their own.
  const inSettings = view === 'settings' || view === 'covers' || view === 'data';
  const section = settingsSectionOf(path);
  const viewTitle = {
    library: t('nav.library'),
    ebooks: t('nav.ebooks'),
    locations: t('nav.locations'),
    wishlist: t('nav.wishlist'),
    stats: t('nav.stats'),
    covers: t('nav.covers'),
    data: t('settings.data'),
    settings: t(SETTINGS.find((s) => s.id === section)?.label ?? 'nav.settings'),
  }[view];
  useDocumentTitle(viewTitle);
  // Favorites used to be a page of its own: old links open the library with its filter.
  useEffect(() => {
    if (path.startsWith('/favorites')) navigate('/?favorite=1', { replace: true });
  }, [path]);
  // Moving to another view puts the focus on its heading, as a page load would; filters do not move it.
  const page = view === 'settings' ? `settings ${section}` : view;
  const shownPage = useRef(page);
  useEffect(() => {
    if (shownPage.current === page) return;
    shownPage.current = page;
    document.querySelector<HTMLElement>('#content h1')?.focus();
  }, [page]);
  const { flush, show: toast } = useSnackbar();

  // If the session expires, any 401 goes back to the login screen, after trying the pending deletions.
  const qc = useQueryClient();
  useEffect(() => preloadAll(() => qc.isFetching() > 0), [qc]);
  useEffect(
    () =>
      qc.getQueryCache().subscribe((ev) => {
        const err = ev.query.state.error;
        if (err instanceof ApiError && err.status === 401)
          void flush({ timeoutMs: SIGN_OUT_FLUSH_MS }).finally(onLogout);
      }),
    [qc, onLogout, flush],
  );

  const addBook = () => setDialog({ kind: 'book', mode: { kind: 'add' } });
  const boughtWish = (w: {
    id: string;
    title: string;
    authors: string[];
    isbn13: string | null;
    coverAssetId: string | null;
  }) =>
    setDialog({
      kind: 'book',
      mode: {
        kind: 'add',
        prefill: {
          wishId: w.id,
          title: w.title,
          authors: w.authors,
          isbn: w.isbn13 ?? undefined,
          coverAssetId: w.coverAssetId ?? undefined,
        },
      },
    });
  const actions = {
    editBook: (work: WorkDTO, edition: EditionDTO) =>
      setDialog({ kind: 'book', mode: { kind: 'edit', work, edition } }),
    newEdition: (work: WorkDTO) => setDialog({ kind: 'book', mode: { kind: 'edition', work } }),
    addCopy: (editionId: string, title: string) =>
      setDialog({ kind: 'copy', mode: { kind: 'add', editionId, title } }),
    editCopy: (copy: CopyDTO) => setDialog({ kind: 'copy', mode: { kind: 'edit', copy } }),
    retireCopy: (copy: CopyDTO) => setDialog({ kind: 'copy', mode: { kind: 'retire', copy } }),
  };

  async function logout() {
    // Deletions still waiting for "Undo" reach the server while the session is valid.
    await flush({ timeoutMs: SIGN_OUT_FLUSH_MS });
    try {
      await api.logout();
    } catch (e) {
      // The session is still open: saying otherwise would leave it to whoever uses this browser next.
      if (!(e instanceof ApiError && e.status === 401)) return toast(errorText(e, t), { kind: 'error' });
    }
    navigate('/');
    onLogout();
  }

  return (
    <div className={`app nav-${mode}`}>
      <a className="skip" href="#content">
        {t('a11y.skipToContent')}
      </a>
      <header className="top">
        <Brand mode={mode} />
        {mode === 'top' && <MainNav mode={mode} view={view} onAdd={addBook} />}
        {/* In Covers and Ebooks the box filters their books; elsewhere it searches the library. The key keeps
            a search being typed in one from landing on the other. */}
        <SearchBox
          key={searchesHere ? view : 'library'}
          scope={view === 'ebooks' ? 'ebooks' : 'library'}
          value={book ? '' : (params.get('q') ?? '')}
          live={searchesHere}
          onSearch={(q) =>
            searchesHere
              ? setParams({ q }, { replace: true })
              : navigate(q ? `/?q=${encodeURIComponent(q)}` : '/')
          }
        />
        {mode === 'top' && (
          <button className="btn primary" onClick={addBook}>
            <Icon name="plus" size={16} />
            {t('book.add')}
          </button>
        )}
        <SettingsLink view={view} />
      </header>
      <main>
        {book && (
          <section className="book" id="content" ref={content} tabIndex={-1} aria-label={t('drawer.label')}>
            <BookPage {...actions} backTo={viewTitle} />
          </section>
        )}
        {viewUsed && (
          <section className="view" id={book ? undefined : 'content'} tabIndex={-1} hidden={!!book}>
            {view === 'library' && <Library onAdd={addBook} />}
            {view === 'ebooks' && <Ebooks />}
            {view === 'locations' && <Locations />}
            {view === 'wishlist' && <Wishlist onBought={boughtWish} />}
            {view === 'stats' && <Stats />}
            {inSettings && <Settings section={section} onLogout={onLogout} onSignOut={() => void logout()} />}
          </section>
        )}
      </main>
      {mode === 'bar' && <MainNav mode={mode} view={view} onAdd={addBook} />}
      {dialog?.kind === 'book' && (
        <BookForm
          mode={dialog.mode}
          onClose={() => setDialog(null)}
          onAddCopy={(id, wishId) =>
            setDialog({ kind: 'copy', mode: { kind: 'add', editionId: id, wishId } })
          }
        />
      )}
      {dialog?.kind === 'copy' && <CopyForm mode={dialog.mode} onClose={() => setDialog(null)} />}
    </div>
  );
}

/**
 * Opening a book starts at the top of its page with the focus on it; closing it goes back to where the view
 * was, with the focus on what opened it.
 */
function useBookOver(book: string | null) {
  const page = useRef<HTMLElement>(null);
  const shown = useRef(book);
  const before = useRef<{ y: number; opener: Element | null }>({ y: 0, opener: null });
  // Read while rendering: once the view is hidden the browser has already moved the scroll and the focus.
  if (book && !shown.current) before.current = { y: window.scrollY, opener: document.activeElement };
  useLayoutEffect(() => {
    if (shown.current === book) return;
    shown.current = book;
    if (book) {
      window.scrollTo(0, 0);
      page.current?.focus({ preventScroll: true });
      return;
    }
    const { y, opener } = before.current;
    window.scrollTo(0, y);
    const view = document.getElementById('content');
    const back = opener && view?.contains(opener) ? opener : view?.querySelector('h1');
    (back as HTMLElement | null | undefined)?.focus({ preventScroll: true });
  }, [book]);
  return page;
}
