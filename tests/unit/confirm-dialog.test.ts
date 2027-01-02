import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";

const files = (directory: string): string[] => readdirSync(directory, { withFileTypes: true }).flatMap((entry) =>
  entry.isDirectory() ? files(join(directory, entry.name)) : /\.tsx?$/.test(entry.name) ? [join(directory, entry.name)] : []);

test("no native browser dialogs are used", () => {
  for (const path of files("src")) {
    const source = readFileSync(path, "utf8");
    assert.doesNotMatch(source, /\b(?:window|globalThis|self)\.(?:alert|confirm|prompt)\b|(?<![\w.])(?:alert|prompt)\(/, path);
    if (/(?<![\w.])confirm\(/.test(source)) assert.match(source, /useConfirm\(\)/, path);
    assert.doesNotMatch(source, /(?<!await |return )(?<![\w.])confirm\(\{/, `${path} must wait for the answer`);
  }
});

test("every component that asks a question also renders the dialog", () => {
  for (const path of files("src/app")) {
    const source = readFileSync(path, "utf8");
    if (source.includes("useConfirm()")) assert.match(source, /\{confirmDialog\}/, path);
  }
});
