import type { ReactNode } from 'react';
import { navigate } from '../lib/router';

/** A link inside the app: followed without loading the page again, and opened apart with ⌘ or Ctrl. */
export function Link({
  to,
  children,
  ...rest
}: {
  to: string;
  children: ReactNode;
  className?: string;
  id?: string;
  'aria-label'?: string;
  'aria-current'?: 'page';
}) {
  return (
    <a
      {...rest}
      href={to}
      onClick={(e) => {
        if (e.metaKey || e.ctrlKey || e.shiftKey) return;
        e.preventDefault();
        navigate(to);
      }}
    >
      {children}
    </a>
  );
}
