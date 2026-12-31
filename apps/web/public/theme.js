// Runs before the page is drawn, so a chosen theme never flashes in the other one (see src/lib/theme.ts).
try {
  const theme = localStorage.getItem('ol.theme');
  if (theme === 'light' || theme === 'dark') document.documentElement.dataset.theme = theme;
} catch {
  // Storage unavailable: the system's theme.
}
