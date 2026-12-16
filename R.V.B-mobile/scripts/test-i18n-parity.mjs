import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const langs = ["en", "fr", "ar"];
const dicts = Object.fromEntries(langs.map((lang) => [
  lang,
  JSON.parse(fs.readFileSync(path.join(root, "src/i18n/locales", `${lang}.json`), "utf8")),
]));

let failures = 0;
let checked = 0;
function fail(message) {
  failures++;
  console.error(`FAIL: ${message}`);
}

function walk(value, pathParts = []) {
  if (typeof value === "string") {
    if (!value.trim()) fail(`${pathParts.join(".")} is empty`);
    return [pathParts.join(".")];
  }
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    fail(`${pathParts.join(".")} is not a translation string/object`);
    return [pathParts.join(".")];
  }
  return Object.entries(value).flatMap(([key, child]) => walk(child, [...pathParts, key]));
}

const keySets = Object.fromEntries(langs.map((lang) => [lang, new Set(walk(dicts[lang]))]));
const reference = keySets.en;
for (const lang of ["fr", "ar"]) {
  for (const key of reference) if (!keySets[lang].has(key)) fail(`${lang} missing ${key}`);
  for (const key of keySets[lang]) if (!reference.has(key)) fail(`${lang} extra ${key}`);
}
checked = reference.size;
if (failures) {
  console.error(`${failures} i18n parity failure(s), ${checked} English keys checked.`);
  process.exit(1);
}
console.log(`Mobile i18n parity passed (${checked} keys in en/fr/ar).`);
