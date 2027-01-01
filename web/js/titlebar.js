// Only the native main window calls this. Keep browser and mobile themes local.
export function followTitlebar({ getTheme, onLayout, setDark, onError, media = matchMedia }) {
  const scheme = media('(prefers-color-scheme: dark)');
  const contrast = media('(forced-colors: active)');
  let last, revision = 0;
  function apply(force = false) {
    const theme = getTheme();
    const dark = !contrast.matches && (theme === 'obsidianDark' || (theme === 'system' && scheme.matches));
    if (!force && dark === last) return;
    last = dark;
    const ticket = ++revision;
    setDark(dark).catch(error => {
      if (ticket !== revision) return;
      last = undefined;
      onError(error);
    });
  }
  onLayout(() => apply());
  // Windows may repaint its own frame on a scheme change, even for a pinned theme.
  scheme.addEventListener('change', () => apply(true));
  contrast.addEventListener('change', () => apply(true));
  apply();
}
