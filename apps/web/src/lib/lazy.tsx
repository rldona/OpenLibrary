/**
 * Pages in files of their own, so the first visit only downloads the library. The rest come while the
 * browser is idle (`preloadAll`): going to one of them does not wait.
 */
import { Component, lazy, Suspense, useState, type ComponentType, type ReactNode } from 'react';
import { ErrorState, LoadingState } from '../components/states';

type Preloadable<P> = ComponentType<P> & { preload: () => Promise<unknown> };
const all: (() => Promise<unknown>)[] = [];

export function lazyPage<P extends object>(
  load: () => Promise<ComponentType<P>>,
  /** What shows while the file arrives: nothing for a dialog. */
  fallback: ReactNode = <LoadingState />,
): Preloadable<P> {
  let ready: ComponentType<P> | undefined;
  let loading: Promise<ComponentType<P>> | undefined;
  const preload = () =>
    (loading ??= load().then(
      (c) => (ready = c),
      (e: unknown) => {
        loading = undefined;
        throw e;
      },
    ));
  all.push(preload);
  function Page(props: P) {
    // Chosen once: a component that changed halfway would lose its state.
    const [Shown] = useState<ComponentType<P>>(
      () => ready ?? (lazy(async () => ({ default: await preload() })) as unknown as ComponentType<P>),
    );
    return (
      <PageBoundary>
        <Suspense fallback={fallback}>
          <Shown {...props} />
        </Suspense>
      </PageBoundary>
    );
  }
  return Object.assign(Page, { preload });
}

/** Downloads every page once the first one has all it asked for (`busy`). Returns how to give up. */
export function preloadAll(busy: () => boolean): () => void {
  const timer = window.setInterval(() => {
    if (busy()) return;
    clearInterval(timer);
    all.forEach((preload) => void preload().catch(() => undefined));
  }, 1000);
  return () => clearInterval(timer);
}

/** After a deploy the files of the old version are gone: loading the page again brings the new ones. */
class PageBoundary extends Component<{ children: ReactNode }, { failed: boolean }> {
  override state = { failed: false };
  static getDerivedStateFromError = () => ({ failed: true });
  override render() {
    return this.state.failed ? <ErrorState onRetry={() => location.reload()} /> : this.props.children;
  }
}
