import assert from "node:assert/strict";
import fs from "node:fs/promises";
import test from "node:test";
import { JSDOM } from "jsdom";
import { mountImportFiles, syncSavedDirectory } from "../app/local/form-defaults.ts";

const html = await fs.readFile(new URL("../app/local-app.html", import.meta.url), "utf8");

test("import starts with the image, suggests but never overwrites an edited name, and requires a file before choosing code language", async t => {
  const dom = new JSDOM(html);
  t.after(() => dom.window.close());
  const form = dom.window.document.querySelector<HTMLFormElement>("#import-form")!;
  const field = (key: string) => form.elements.namedItem(key) as HTMLInputElement;
  const choose = (key: string, name?: string) => {
    Object.defineProperty(field(key), "files", { configurable: true, value: name ? [new dom.window.File(["fixture"], name)] : [] });
    field(key).dispatchEvent(new dom.window.Event("change", { bubbles: true }));
  };
  mountImportFiles(form);
  assert.equal(field("language").disabled, true);
  assert.equal(field("language").closest("label")!.hidden, true);
  choose("image", "对照图.v1.png"); assert.equal(field("title").value, "对照图.v1");
  choose("image", "对照图.v2.png"); assert.equal(field("title").value, "对照图.v2");
  field("title").value = "我写的标题";
  choose("image", "其他.jpg"); assert.equal(field("title").value, "我写的标题");
  choose("code", "scatter.py"); assert.equal(field("language").value, "Python"); assert.equal(field("language").disabled, false);
  field("confirmed").checked = true;
  choose("code", "plot.R"); assert.equal(field("language").value, "R");
  assert.equal(field("confirmed").checked, false, "a different file pair needs its own author confirmation");
  choose("code", "notes.txt"); assert.equal(field("language").value, "", "plain text is not assumed to be R code");
  choose("code"); assert.equal(field("language").disabled, true);
  assert.equal(new dom.window.FormData(form).has("language"), false);
});

test("refreshing a directory reflects the saved path but preserves a typed replacement", t => {
  const dom = new JSDOM(html); t.after(() => dom.window.close());
  const directory = dom.window.document.querySelector<HTMLInputElement>("#library-directory")!;
  syncSavedDirectory(directory, "/known"); assert.equal(directory.value, "/known");
  directory.value = "/typing";
  syncSavedDirectory(directory, "/newer"); assert.equal(directory.value, "/typing");
  assert.equal(directory.defaultValue, "/newer");
  assert.notEqual(directory.form, dom.window.document.querySelector<HTMLInputElement>("#workspace-directory")!.form);
});
