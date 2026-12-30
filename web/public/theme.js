(() => {
  const key = "perpay:theme";
  const media = window.matchMedia?.("(prefers-color-scheme: dark)");
  const listeners = new Set();
  const valid = (value) => value === "light" || value === "dark" || value === "system";
  const allowStored = document.querySelector('meta[name="perpay-theme-toggle"]')?.getAttribute("content") !== "false";
  const defaultMeta = document.querySelector('meta[name="perpay-default-theme"]')?.getAttribute("content");
  const defaultTheme = valid(defaultMeta) ? defaultMeta : "system";
  const getSystemTheme = () => media?.matches ? "dark" : "light";
  const savedPreference = value => valid(value) ? value : defaultTheme;
  let preference = defaultTheme;
  if (allowStored) {
    try { preference = savedPreference(window.localStorage.getItem(key)); } catch {}
    window.addEventListener("storage", event => {
      if (event.key !== key && event.key !== null) return;
      preference = savedPreference(event.newValue);
      apply();
    });
  }
  function apply() {
    const resolved = preference === "system" ? getSystemTheme() : preference;
    const scheme = preference === "system" ? "light dark" : preference;
    document.documentElement.classList.toggle("dark", resolved === "dark");
    document.documentElement.dataset.theme = resolved;
    document.querySelector('meta[name="color-scheme"]')?.setAttribute("content", scheme);
    document.querySelector('meta[name="theme-color"]')?.setAttribute("content", resolved === "dark" ? "#0a0a0a" : "#ffffff");
    for (const listener of listeners) listener();
  }
  window.perpayTheme = Object.freeze({
    getPreference: () => preference,
    getSystemTheme,
    setPreference(value) {
      if (!valid(value)) return;
      preference = value;
      if (allowStored) {
        try {
          if (value === defaultTheme) window.localStorage.removeItem(key);
          else window.localStorage.setItem(key, value);
        } catch {}
      }
      apply();
    },
    subscribe(listener) { listeners.add(listener); return () => listeners.delete(listener); },
  });
  media?.addEventListener("change", apply);
  apply();
})();
