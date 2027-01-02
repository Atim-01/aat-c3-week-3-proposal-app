/** Scrolls to an element once it is rendered, highlights it briefly and moves focus to it. */
export function revealElement(selector: string, fallback?: string) {
  let attempts = 0;
  const find = () => {
    const element = document.querySelector<HTMLElement>(selector) ?? (attempts > 5 && fallback ? document.querySelector<HTMLElement>(fallback) : null);
    if (!element) {
      attempts += 1;
      if (attempts < 20) window.setTimeout(find, 50);
      return;
    }
    element.scrollIntoView({ block: "center" });
    element.classList.add("is-revealed");
    window.setTimeout(() => element.classList.remove("is-revealed"), 3000);
    const control = element.querySelector<HTMLElement>("input:not(:disabled), textarea:not(:disabled), select:not(:disabled)") ?? element.querySelector<HTMLElement>("button:not(:disabled)") ?? element;
    if (control === element && !element.hasAttribute("tabindex")) element.setAttribute("tabindex", "-1");
    control.focus({ preventScroll: true });
  };
  window.setTimeout(find, 0);
}
