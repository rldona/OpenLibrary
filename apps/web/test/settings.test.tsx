import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { api } from '../src/api';
import { useLocation } from '../src/lib/router';
import { setTheme } from '../src/lib/theme';
import { settingsSectionOf } from '../src/lib/settings';
import { Settings } from '../src/pages/Settings';
import { axeViolations, renderUi, setWidth } from './render';

const realMatchMedia = window.matchMedia;
const onLogout = vi.fn();
const onSignOut = vi.fn();
const session = (id: string, current: boolean) => ({
  id,
  kind: 'device' as const,
  name: id,
  platform: 'android',
  createdAt: '2026-11-01T10:00:00Z',
  lastSeenAt: '2026-11-02T10:00:00Z',
  current,
});

function Page() {
  const { path } = useLocation();
  return (
    <main>
      <Settings section={settingsSectionOf(path)} onLogout={onLogout} onSignOut={onSignOut} />
    </main>
  );
}
const open = (path: string) => {
  history.replaceState(null, '', path);
  return renderUi(<Page />);
};

beforeEach(() => {
  setWidth(1280);
  onLogout.mockClear();
  onSignOut.mockClear();
  vi.spyOn(api, 'health').mockResolvedValue({
    status: 'ok',
    version: '9.9.9',
    time: '2026-11-01T10:00:00Z',
    epoch: '1c4c22c6-0000',
  } as Awaited<ReturnType<typeof api.health>>);
  vi.spyOn(api, 'passkeys').mockResolvedValue({ items: [] });
  vi.spyOn(api, 'devices').mockResolvedValue({
    items: [session('Laptop', true), session('Pixel', false)],
  } as Awaited<ReturnType<typeof api.devices>>);
});
afterEach(() => {
  setTheme('system');
  localStorage.setItem('ol.lang', 'en');
  window.matchMedia = realMatchMedia;
  vi.restoreAllMocks();
  history.replaceState(null, '', '/');
});

describe('settings', () => {
  it('shows the sections next to the open one', async () => {
    open('/settings');
    expect(screen.getByRole('heading', { level: 1, name: 'General' })).toBeTruthy();
    expect(await screen.findByText('9.9.9')).toBeTruthy();
    const nav = within(screen.getByRole('navigation', { name: 'Settings' }));
    expect(nav.getAllByRole('link').map((l) => l.getAttribute('href'))).toEqual([
      '/settings/general',
      '/covers',
      '/settings/ebooks',
      '/data',
      '/settings/access',
    ]);
    expect(nav.getByRole('link', { name: /General/ }).getAttribute('aria-current')).toBe('page');
    expect(await axeViolations(document.body)).toEqual([]);

    await userEvent.click(nav.getByRole('link', { name: /Access and devices/ }));
    expect(location.pathname).toBe('/settings/access');
    expect(screen.getByRole('heading', { level: 1, name: 'Access and devices' })).toBeTruthy();
    expect(await screen.findByText('Pixel')).toBeTruthy();
    expect(await axeViolations(document.body)).toEqual([]);

    await userEvent.click(screen.getByRole('button', { name: 'Sign out' }));
    expect(onSignOut).toHaveBeenCalledOnce();
  });

  it('on a phone is a list, and each section goes back to it', async () => {
    setWidth(375);
    open('/settings');
    expect(screen.getByRole('heading', { level: 1, name: 'Settings' })).toBeTruthy();
    expect(screen.queryByRole('radiogroup')).toBeNull();
    expect(await axeViolations(document.body)).toEqual([]);
    await userEvent.click(screen.getByRole('link', { name: /General/ }));
    expect(screen.getByRole('radiogroup', { name: 'Theme' })).toBeTruthy();
    expect(screen.queryByRole('navigation', { name: 'Settings' })).toBeNull();
    await userEvent.click(screen.getByRole('link', { name: 'Settings' }));
    expect(screen.getByRole('navigation', { name: 'Settings' })).toBeTruthy();
  });

  it('chooses the theme and remembers it', async () => {
    open('/settings/general');
    expect(document.documentElement.dataset.theme).toBeUndefined();
    await userEvent.click(screen.getByRole('radio', { name: 'Dark' }));
    expect(document.documentElement.dataset.theme).toBe('dark');
    expect(localStorage.getItem('ol.theme')).toBe('dark');
    await userEvent.click(screen.getByRole('radio', { name: 'System' }));
    expect(document.documentElement.dataset.theme).toBeUndefined();
  });

  it('revokes another device after asking, and signs out when it is this one', async () => {
    const revoke = vi.spyOn(api, 'revoke').mockResolvedValue(undefined as never);
    open('/settings/access');
    const row = async (name: string) => within((await screen.findByText(name)).closest('li')!);
    await userEvent.click((await row('Pixel')).getByRole('button', { name: 'Revoke' }));
    await userEvent.click(
      within(await screen.findByRole('alertdialog')).getByRole('button', { name: 'Revoke' }),
    );
    await waitFor(() => expect(revoke).toHaveBeenCalledWith('Pixel'));
    expect(onLogout).not.toHaveBeenCalled();

    await userEvent.click((await row('Laptop')).getByRole('button', { name: 'Revoke' }));
    await userEvent.click(
      within(await screen.findByRole('alertdialog')).getByRole('button', { name: 'Revoke' }),
    );
    await waitFor(() => expect(onLogout).toHaveBeenCalledOnce());
  });

  it('changes the password in a dialog that checks both are the same', async () => {
    const change = vi.spyOn(api, 'changePassword').mockResolvedValue(undefined as never);
    open('/settings/access');
    await userEvent.click(screen.getByRole('button', { name: 'Change password' }));
    const dialog = await screen.findByRole('dialog', { name: 'Change password' });
    const type = (label: RegExp, v: string) => userEvent.type(within(dialog).getByLabelText(label), v);
    await type(/^Current/, 'old password 1');
    await type(/^New/, 'new password 123');
    await type(/^Repeat/, 'new password 12');
    const save = within(dialog).getByRole('button', { name: 'Change password' });
    await userEvent.click(save);
    expect(within(dialog).getByText('The new passwords do not match.')).toBeTruthy();
    expect(change).not.toHaveBeenCalled();
    await type(/^Repeat/, '3');
    await userEvent.click(save);
    await waitFor(() =>
      expect(change).toHaveBeenCalledWith({ current: 'old password 1', next: 'new password 123' }),
    );
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  });
});
