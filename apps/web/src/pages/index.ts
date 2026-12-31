/** The pages that are not in the first download, which only has the library (lib/lazy.tsx). */
import { lazyPage } from '../lib/lazy';

export const BookPage = lazyPage(() => import('./BookPage').then((m) => m.BookPage));
export const Locations = lazyPage(() => import('./Locations').then((m) => m.Locations));
export const Wishlist = lazyPage(() => import('./Wishlist').then((m) => m.Wishlist));
export const Stats = lazyPage(() => import('./Stats').then((m) => m.Stats));
export const Ebooks = lazyPage(() => import('./Ebooks').then((m) => m.Ebooks));
export const Settings = lazyPage(() => import('./Settings').then((m) => m.Settings));
export const BookForm = lazyPage(() => import('./BookForm').then((m) => m.BookForm), null);
export const CopyForm = lazyPage(() => import('./CopyForm').then((m) => m.CopyForm), null);
export const Login = lazyPage(() => import('./Login').then((m) => m.Login));
