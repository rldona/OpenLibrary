import { navigate } from '../lib/router';
import { useI18n } from '../i18n';

/** The library's two sides: the books on paper and the ebooks. */
export function PaperOrDigital({ digital }: { digital: boolean }) {
  const { t } = useI18n();
  const link = (to: string, label: string, on: boolean) => (
    <a
      href={to}
      className={on ? 'on' : ''}
      aria-current={on ? 'page' : undefined}
      onClick={(e) => {
        e.preventDefault();
        navigate(to);
      }}
    >
      {label}
    </a>
  );
  return (
    <nav className="seg paper-digital" aria-label={t('ebooks.paperOrDigital')}>
      {link('/', t('ebooks.paper'), !digital)}
      {link('/ebooks', t('ebooks.digital'), digital)}
    </nav>
  );
}
