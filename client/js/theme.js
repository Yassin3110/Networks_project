// theme.js
// Light and dark theme for the lamma app.
//
// The look of each theme lives in css/tokens.css: the same token names
// (--bg, --text, ...) get different values under <html data-theme="dark">.
// This file only decides WHICH theme is on and remembers the choice.
//
// It is loaded with a plain <script> as the first thing in <head>, before
// the stylesheets, so data-theme is set before anything is drawn. That way
// the page never flashes the wrong theme on load.
//
// Use from other files (like calling static methods on a Java class):
//   Theme.get()        -> "light" or "dark"
//   Theme.set("dark")  -> switch and remember
//   Theme.toggle()     -> switch to the other one, returns the new theme

(function () {
  const STORAGE_KEY = 'lamma:theme';
  const root = document.documentElement;

  // Reads the saved choice. Returns "light", "dark" or null if nothing valid is saved.
  // try/catch because some browsers block localStorage (private mode), like a
  // Java method that can throw a SecurityException.
  function loadSaved() {
    try {
      const saved = localStorage.getItem(STORAGE_KEY);
      return saved === 'light' || saved === 'dark' ? saved : null;
    } catch (err) {
      return null;
    }
  }

  // The phone's own setting (Settings > Display > Dark mode), used when the
  // user has never picked a theme in the app.
  function systemTheme() {
    return window.matchMedia && window.matchMedia('(prefers-color-scheme: dark)').matches
      ? 'dark'
      : 'light';
  }

  // Makes the browser's top bar (address bar on Android) match the page
  // background. The colour is read from the --bg token, so no colour is
  // written here. Before the stylesheet has loaded --bg is still empty;
  // then we simply try again when the page finishes loading.
  function updateThemeColor() {
    const meta = document.querySelector('meta[name="theme-color"]');
    // On Log in the top of the page is the blue hero, so the bar takes --hero.
    const token = root.classList.contains('on-login') ? '--hero' : '--bg';
    const bg = getComputedStyle(root).getPropertyValue(token).trim();
    if (meta !== null && bg !== '') {
      meta.setAttribute('content', bg);
    }
  }

  function get() {
    return root.dataset.theme === 'dark' ? 'dark' : 'light';
  }

  // Switches to the given theme and saves it on the phone.
  function set(theme) {
    const value = theme === 'dark' ? 'dark' : 'light';
    root.dataset.theme = value;
    try {
      localStorage.setItem(STORAGE_KEY, value);
    } catch (err) { /* storage blocked: the theme still changes, it just is not remembered */ }
    updateThemeColor();
    return value;
  }

  function toggle() {
    return set(get() === 'dark' ? 'light' : 'dark');
  }

  // Runs right away, while the <head> is being read: apply the theme without
  // saving it, so "follow the phone's setting" stays the default until the
  // user taps the switch.
  root.dataset.theme = loadSaved() || systemTheme();

  // If the user never picked a theme, follow the phone when it changes
  // (for example automatic dark mode at sunset).
  if (window.matchMedia) {
    window.matchMedia('(prefers-color-scheme: dark)').addEventListener('change', () => {
      if (loadSaved() === null) {
        root.dataset.theme = systemTheme();
        updateThemeColor();
      }
    });
  }

  document.addEventListener('DOMContentLoaded', updateThemeColor);
  window.addEventListener('load', updateThemeColor);

  window.Theme = { get, set, toggle, updateThemeColor };
})();
