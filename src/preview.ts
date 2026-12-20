import { DOMPurify, marked } from "./vendor/libs.js";

marked.use({
  gfm: true,
  breaks: true,
});

const SANITIZE_OPTIONS = {
  FORBID_TAGS: ["style"],
  FORBID_ATTR: ["style"],
};

type RenderOptions = { immediate?: boolean };

export type Preview = {
  render(source: string, options?: RenderOptions): void;
};

function createElement(tagName: string, className: string, text?: string): HTMLElement {
  const element = document.createElement(tagName);
  element.className = className;
  if (text) {
    element.textContent = text;
  }
  return element;
}

export function createPreview({ container }: { container: HTMLElement }): Preview {
  if (!container) {
    throw new Error("Markup preview: a container element is required.");
  }

  if (!marked || typeof marked.parse !== "function" || !DOMPurify) {
    throw new Error("Markup preview: Markdown libraries did not load.");
  }

  let frameId = 0;
  let pendingSource = "";

  function showEmpty() {
    container.classList.add("preview-empty");
    container.replaceChildren(
      createElement("p", "preview-empty-title", "Nothing to preview yet"),
      createElement("p", "preview-empty-text", "Your formatted Markdown will appear here."),
    );
  }

  function showError() {
    container.classList.add("preview-empty");
    container.replaceChildren(
      createElement(
        "p",
        "preview-error",
        "This preview could not be rendered. Check the Markdown and try again.",
      ),
    );
  }

  function addLinkSafety() {
    for (const link of container.querySelectorAll<HTMLAnchorElement>("a[href]")) {
      const href = link.getAttribute("href") || "";
      if (/^(https?:)?\/\//i.test(href)) {
        link.setAttribute("target", "_blank");
        link.setAttribute("rel", "noopener noreferrer");
      }
    }

    for (const checkbox of container.querySelectorAll<HTMLInputElement>('input[type="checkbox"]')) {
      checkbox.disabled = true;
    }
  }

  function renderNow(source: string) {
    if (typeof source !== "string" || source.trim() === "") {
      showEmpty();
      return;
    }

    try {
      const rendered = marked.parse(source);
      if (typeof rendered !== "string") {
        throw new Error("Unexpected asynchronous Markdown result.");
      }

      const clean = DOMPurify.sanitize(rendered, SANITIZE_OPTIONS);
      if (clean.trim() === "") {
        showEmpty();
        return;
      }

      container.classList.remove("preview-empty");
      container.innerHTML = clean;
      addLinkSafety();
    } catch (error) {
      console.error("Markup preview: failed to render Markdown.", error);
      showError();
    }
  }

  function render(source: string, { immediate = false }: RenderOptions = {}) {
    pendingSource = source;

    if (immediate) {
      if (frameId) {
        window.cancelAnimationFrame(frameId);
        frameId = 0;
      }
      renderNow(pendingSource);
      return;
    }

    if (frameId) {
      return;
    }

    frameId = window.requestAnimationFrame(() => {
      frameId = 0;
      renderNow(pendingSource);
    });
  }

  return { render };
}
