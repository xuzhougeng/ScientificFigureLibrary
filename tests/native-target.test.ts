import assert from "node:assert/strict";
import test from "node:test";
import { nativeTargetKey, targetPathDigest } from "../src/native-target.ts";
import { sameLibraryBindingPath } from "../src/library-runtime.ts";

test("native-target v1 receipts retain pre-refactor digest bytes on Windows and POSIX", () => {
  assert.equal(targetPathDigest("C:/Figures/old/../e\u0301", "win32"),
    "d547461ba13d51a44977a75ac7a5ebeed6cee7a1d39389d56ec43a9d1fb2c60c");
  assert.equal(targetPathDigest("/Figures/old/../e\u0301", "linux"),
    "b87959b00c59f5e15b408f97b3067652b1937a522405d585e0184603223aca11");
  assert.notEqual(nativeTargetKey("/A", "linux"), nativeTargetKey("/a", "linux"));
});

test("binding matches native case rules but does not fold Unicode like a target receipt", () => {
  assert.equal(sameLibraryBindingPath("C:/LIB", "c:/lib", "win32"), true);
  assert.equal(sameLibraryBindingPath("/LIB", "/lib", "linux"), false);
  assert.equal(sameLibraryBindingPath("/lib/e\u0301", "/lib/é", "linux"), false);
  assert.equal(nativeTargetKey("/lib/e\u0301", "linux"), nativeTargetKey("/lib/é", "linux"));
});
