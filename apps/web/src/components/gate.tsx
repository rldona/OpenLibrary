/** The page shown before the library opens: what it asks for on one side, a bookcase on the other. */
import type { ReactNode } from 'react';
import { LanguageSwitch } from '../i18n';
import { bookLook, Logo } from './ui';

const BOARDS = 3;
const ON_EACH = 26;

/** Books without titles: whose they are is only known after signing in. */
function Bookcase() {
  return (
    <div className="gate-case" aria-hidden="true">
      {Array.from({ length: BOARDS }, (_, b) => (
        <div key={b}>
          {Array.from({ length: ON_EACH }, (_, i) => {
            const { cloth, ink, h } = bookLook(`${b}-${i}`);
            return (
              <span
                key={i}
                style={{
                  background: cloth,
                  color: ink,
                  width: 30 + ((h >>> 5) % 5) * 9,
                  height: `${68 + ((h >>> 9) % 6) * 5}%`,
                }}
              />
            );
          })}
        </div>
      ))}
    </div>
  );
}

export function Gate({ children }: { children: ReactNode }) {
  return (
    <main className="gate">
      <div className="gate-text">
        <div className="row-between">
          <div className="brand">
            <Logo className="logo" />
            OpenLibrary
          </div>
          <LanguageSwitch />
        </div>
        <div className="gate-form">{children}</div>
      </div>
      <Bookcase />
    </main>
  );
}
