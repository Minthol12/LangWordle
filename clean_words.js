import fs from "fs";

const files = [
  "words/en-5.json",
  "words/fr-5.json",
  "words/de-5.json"
];

function clean(w) {
  return String(w)
    .toLowerCase()
    .trim()
    .replace(/[^a-zàâäçéèêëïîôöùûüÿœß]/gi, "") // keep letters + accents + ß
    .normalize("NFC");
}

for (const f of files) {
  const arr = JSON.parse(fs.readFileSync(f, "utf8"));
  const cleaned = [...new Set(arr.map(clean).filter(w => w.length === 5))];
  fs.writeFileSync(f, JSON.stringify(cleaned, null, 2), "utf8");
  console.log(f, "=>", cleaned.length, "words");
}
