/** Refresh the saved value without erasing a path someone is still typing. */
export function syncSavedDirectory(field: HTMLInputElement, saved: string) {
  const untouched = field.value === field.defaultValue;
  field.defaultValue = saved;
  if (untouched) field.value = saved;
}

/** Infer only what the selected files actually tell us; authors can edit the title. */
export function mountImportFiles(form: HTMLFormElement) {
  const field = (name: string) => form.elements.namedItem(name) as HTMLInputElement;
  const title = field("title"), image = field("image"), code = field("code");
  const language = form.elements.namedItem("language") as HTMLSelectElement;
  const label = language.closest("label")!;
  let lastSuggestion: string | undefined;
  function syncCode() {
    const file = code.files?.[0];
    const inferred = /\.py$/iu.test(file?.name ?? "") ? "Python" : /\.r$/iu.test(file?.name ?? "") ? "R" : "";
    label.hidden = !file;
    language.disabled = !file;
    language.value = inferred;
  }
  image.addEventListener("change", () => {
    const name = image.files?.[0]?.name.replace(/\.[^.]+$/u, "");
    if (name && (!title.value.trim() || title.value === lastSuggestion)) title.value = name;
    lastSuggestion = name;
    field("confirmed").checked = false;
  });
  code.addEventListener("change", () => { syncCode(); field("confirmed").checked = false; });
  form.addEventListener("reset", () => { lastSuggestion = undefined; queueMicrotask(syncCode); });
  syncCode();
}
