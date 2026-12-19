(() => {
  let theme: "light" | "dark" | null = null;

  try {
    const stored = localStorage.getItem("markup.theme");
    const parsed: unknown = stored ? JSON.parse(stored) : null;
    if (parsed === "light" || parsed === "dark") {
      theme = parsed;
    }
  } catch {
  }

  if (!theme) {
    theme = window.matchMedia("(prefers-color-scheme: dark)").matches ? "dark" : "light";
  }

  document.documentElement.dataset.theme = theme;
  document
    .getElementById("meta-theme-color")
    ?.setAttribute("content", theme === "dark" ? "#1b1b19" : "#fcfcfb");
})();
