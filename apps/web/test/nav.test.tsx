import { afterEach, describe, expect, it, vi } from 'vitest';
import { screen, within } from '@testing-library/react';
import { Brand, MainNav, SettingsLink } from '../src/components/nav';
import { useNavMode } from '../src/lib/media';
import { axeViolations, renderUi, setWidth } from './render';

const realMatchMedia = window.matchMedia;
afterEach(() => {
  window.matchMedia = realMatchMedia;
});

function Nav() {
  const mode = useNavMode();
  return (
    <header data-mode={mode}>
      <Brand mode={mode} />
      <MainNav mode={mode} view="wishlist" onAdd={onAdd} />
      <SettingsLink view="covers" />
    </header>
  );
}
const onAdd = vi.fn();
const mode = () => document.querySelector('[data-mode]')!.getAttribute('data-mode');

/** Checks the navigation's links by accessible name, in order. */
function expectLinks(names: string[]) {
  const nav = within(screen.getByRole('navigation', { name: 'Main menu' }));
  expect(nav.getAllByRole('link').map((l) => l.textContent)).toEqual(names);
}

describe('adaptive navigation', () => {
  it('is a bottom bar with "Add book" in the middle below 900 px', async () => {
    setWidth(375);
    const { container } = renderUi(<Nav />);
    expect(mode()).toBe('bar');
    expect(container.querySelector('.bottom-bar')).toBeTruthy();
    expectLinks(['Library', 'Locations', 'Wishlist', 'Statistics']);
    expect(container.querySelector('.bottom-bar')!.children[2]).toBe(
      screen.getByRole('button', { name: 'Add book' }),
    );
    screen.getByRole('button', { name: 'Add book' }).click();
    expect(onAdd).toHaveBeenCalledOnce();
    expect(screen.getByRole('link', { name: 'Wishlist' }).getAttribute('aria-current')).toBe('page');
    expect(await axeViolations(document.body)).toEqual([]);
  });

  it('is in the header from 900 px', async () => {
    setWidth(900);
    const { container } = renderUi(<Nav />);
    expect(mode()).toBe('top');
    expect(container.querySelector('.top-nav')).toBeTruthy();
    expect(container.querySelector('.brand')!.textContent).toBe('OpenLibrary');
    expectLinks(['Library', 'Locations', 'Wishlist', 'Statistics']);
    expect(await axeViolations(document.body)).toEqual([]);
  });

  it('counts the ebooks as the library, and covers as settings', () => {
    renderUi(
      <>
        <MainNav mode="top" view="ebooks" onAdd={onAdd} />
        <SettingsLink view="covers" />
      </>,
    );
    expect(screen.getByRole('link', { name: 'Library' }).getAttribute('aria-current')).toBe('page');
    expect(screen.getByRole('link', { name: 'Settings' }).getAttribute('aria-current')).toBe('page');
  });
});
