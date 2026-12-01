/** Only the candidates already on this page. Each opened detail requests its own
 * preview as usual; stepping doesn't fetch another page, confirm, or materialize. */
export function mountDetailNavigation(dialog: HTMLDialogElement, index: number, count: number, go: (next: number) => void) {
  if (index < 0 || count < 2) return;
  const document = dialog.ownerDocument;
  const nav = document.createElement("nav");
  nav.className = "detail-navigation";
  nav.setAttribute("aria-label", "当前页参考图");
  function step(offset: number) {
    const next = index + offset;
    if (dialog.open && next >= 0 && next < count) go(next);
  }
  function button(text: string, offset: number, disabled: boolean) {
    const button = document.createElement("button");
    button.type = "button";
    button.className = "quiet";
    button.textContent = text;
    button.disabled = disabled;
    button.onclick = () => step(offset);
    return button;
  }
  const position = document.createElement("span");
  position.textContent = `当前页 ${index + 1} / ${count}`;
  nav.append(button("上一张", -1, index === 0), position, button("下一张", 1, index + 1 === count));
  dialog.querySelector(".detail-toolbar")!.after(nav);
  dialog.addEventListener("keydown", event => {
    if (event.defaultPrevented || event.isComposing || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey ||
        (event.key !== "ArrowLeft" && event.key !== "ArrowRight")) return;
    const target = event.target;
    if (!(target instanceof Element) || target.closest("dialog") !== dialog ||
        target.closest("input, textarea, select, [contenteditable], [role=textbox], [role=slider], [role=combobox]")) return;
    event.preventDefault();
    step(event.key === "ArrowLeft" ? -1 : 1);
  });
}
