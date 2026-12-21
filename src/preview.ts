import { DOMPurify, marked } from "./vendor/libs.js";
import { alignmentExtension } from "./alignment.js";
import { resolveAssetUrl } from "./assets.js";
import { createImageExtension, scanImages } from "./images.js";

marked.use(
  { gfm: true, breaks: true },
  alignmentExtension,
  createImageExtension(),
  {
    renderer: {
      paragraph(token) {
        if (token.tokens.length === 1) {
          const only = token.tokens[0];
          if (
            only.type === "markupImage" &&
            (Boolean(only.title) || only.width !== null)
          ) {
            return `${this.parser.parseInline(token.tokens)}\n`;
          }
        }
        return `<p>${this.parser.parseInline(token.tokens)}</p>\n`;
      },
    },
  },
);

const SANITIZE_OPTIONS = {
  FORBID_TAGS: ["style"],
  FORBID_ATTR: ["style"],
};

type RenderOptions = { immediate?: boolean };

export type Preview = {
  render(source: string, options?: RenderOptions): void;
};

type PreviewOptions = {
  container: HTMLElement;
  onImageSelect?: (index: number) => void;
  onImageFile?: (file: File) => void | Promise<void>;
};

function createElement(tagName: string, className: string, text?: string): HTMLElement {
  const element = document.createElement(tagName);
  element.className = className;
  if (text) {
    element.textContent = text;
  }
  return element;
}

function validImageWidth(value: string | undefined): string | null {
  if (!value || !/^(?:100|[1-9]\d?)%$/.test(value)) {
    return null;
  }
  return value;
}

function markMissingImage(image: HTMLImageElement) {
  image.classList.add("is-missing");
  image.closest(".md-figure")?.classList.add("is-missing");
}

function assignImageIndices(container: HTMLElement, source: string) {
  const occurrences = scanImages(source);
  const images = container.querySelectorAll<HTMLImageElement>("img[data-image-raw]");
  let cursor = 0;

  for (const image of images) {
    const raw = image.dataset.imageRaw ?? "";
    let matchIndex = -1;

    for (let index = cursor; index < occurrences.length; index += 1) {
      if (occurrences[index].raw === raw) {
        matchIndex = index;
        break;
      }
    }

    if (matchIndex !== -1) {
      image.dataset.imageIndex = String(matchIndex);
      cursor = matchIndex + 1;
    }
    image.removeAttribute("data-image-raw");
  }
}

function hydrateImages(container: HTMLElement) {
  const images = container.querySelectorAll<HTMLImageElement>("img[data-image-index]");

  for (const image of images) {
    const figure = image.closest<HTMLElement>(".md-figure");
    if (figure) {
      const width = validImageWidth(figure.dataset.width);
      if (width) {
        figure.style.width = width;
      }
    }

    image.addEventListener("error", () => markMissingImage(image));

    const assetId = image.dataset.markupAsset;
    if (assetId) {
      void resolveAssetUrl(assetId).then((url) => {
        if (!container.contains(image)) {
          return;
        }
        if (!url) {
          markMissingImage(image);
          return;
        }
        image.src = url;
      });
    } else if (image.complete && image.naturalWidth === 0 && image.getAttribute("src")) {
      markMissingImage(image);
    }
  }
}

export function createPreview({
  container,
  onImageSelect,
  onImageFile,
}: PreviewOptions): Preview {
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
      assignImageIndices(container, source);
      addLinkSafety();
      hydrateImages(container);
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

  container.addEventListener("click", (event) => {
    const target = event.target instanceof Element ? event.target : null;
    const image = target?.closest<HTMLImageElement>("img[data-image-index]");
    if (!image) {
      return;
    }

    const index = Number.parseInt(image.dataset.imageIndex ?? "", 10);
    if (Number.isInteger(index)) {
      onImageSelect?.(index);
    }
  });

  function firstDroppedImage(data: DataTransfer | null): File | null {
    if (!data) {
      return null;
    }
    for (const file of Array.from(data.files ?? [])) {
      if (file.type.startsWith("image/")) {
        return file;
      }
    }
    return null;
  }

  container.addEventListener("dragover", (event) => {
    if (firstDroppedImage(event.dataTransfer)) {
      event.preventDefault();
    }
  });

  container.addEventListener("drop", (event) => {
    const file = firstDroppedImage(event.dataTransfer);
    if (!file) {
      return;
    }
    event.preventDefault();
    void onImageFile?.(file);
  });

  return { render };
}
