// Hand-maintained (not written by the capture scripts). capture\config.ps1
// keeps its own hero and map lists in step with this file.
//
// Static reference data: which role each hero belongs to, and the canonical
// map name list (used to bucket OCR'd "MODE | MAP" text consistently even
// when accents/punctuation/spacing vary between the OCR output and this list).

export const HERO_ROLES = {
  Tank: [
    "D.Mon", "D.Va", "Domina", "Doomfist", "Hazard", "Junker Queen", "Mauga",
    "Orisa", "Ramattra", "Reinhardt", "Roadhog", "Sigma", "Winston",
    "Wrecking Ball", "Zarya",
  ],
  DPS: [
    "Anran", "Ashe", "Bastion", "Cassidy", "Echo", "Emre", "Freja", "Genji",
    "Hanzo", "Hudson", "Junkrat", "Mei", "Pharah", "Reaper", "Shion", "Sierra",
    "Sojourn", "Soldier: 76", "Sombra", "Symmetra", "Torbjörn", "Tracer",
    "Vendetta", "Venture", "Widowmaker",
  ],
  Support: [
    "Ana", "Baptiste", "Brigitte", "Illari", "Jetpack Cat", "Juno", "Kiriko",
    "Lifeweaver", "Lúcio", "Mercy", "Mizuki", "Moira", "Wuyang", "Zenyatta",
  ],
};

export const ROLE_ORDER = ["Tank", "DPS", "Support"];
HERO_ROLES.Support.push("Doctrine");

export const CANONICAL_MAPS = [
  "Dorado", "Eichenwalde", "Hollywood", "Ilios", "King's Row", "Lijiang Tower",
  "Nepal", "Numbani", "Route 66", "Watchpoint: Gibraltar", "Junkertown",
  "Oasis", "Blizzard World", "Busan", "Rialto", "Havana", "Circuit Royal",
  "Colosseo", "Esperança", "Midtown", "New Queen Street", "Paraíso",
  "Shambali Monastery", "Antarctic Peninsula", "New Junk City", "Samoa",
  "Suravasa", "Runasapi", "Aatlis", "Neon Junction", "Hanaoka",
  "Throne of Anubis", "Grimsvotn",
];

// Strips accents/punctuation/case so "Soldier: 76" == "Soldier 76" == "soldier76",
// and "Lúcio" == "Lucio" — the OCR'd/derived name and this reference list
// won't always agree on exact formatting.
function normalizeKey(name) {
  return (name || "")
    .toLowerCase()
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .replace(/[^a-z0-9]/g, "");
}

const HERO_ROLE_LOOKUP = {};
for (const role of ROLE_ORDER) {
  for (const name of HERO_ROLES[role]) {
    HERO_ROLE_LOOKUP[normalizeKey(name)] = role;
  }
}

export function getHeroRole(heroName) {
  return HERO_ROLE_LOOKUP[normalizeKey(heroName)] || "Unknown";
}

const CANONICAL_MAP_LOOKUP = {};
for (const map of CANONICAL_MAPS) {
  CANONICAL_MAP_LOOKUP[normalizeKey(map)] = map;
}

// "ESCORT | SHAMBALI MONASTERY" -> "Shambali Monastery" (falls back to the
// raw, trimmed segment if it doesn't match anything in CANONICAL_MAPS, e.g.
// OCR noise or a map added after this list was written).
//
// OCR usually reads the divider as a letter rather than a pipe - "HYBRID I
// HOLLYWOOD" - so the split has to be on a single separator character with
// spaces either side. Splitting on any "I" would cut "ILIOS" in half.
export function extractMapName(rawMapText) {
  if (!rawMapText) return "Unknown";
  const parts = rawMapText.split(/\s+[|Il1J]\s+/);
  const segment = parts[parts.length - 1].trim();
  return canonicalMapName(segment) || segment;
}

function levenshtein(a, b) {
  const row = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) {
    let diagonal = row[0];
    row[0] = i;
    for (let j = 1; j <= b.length; j++) {
      const above = row[j];
      row[j] = Math.min(row[j] + 1, row[j - 1] + 1, diagonal + (a[i - 1] === b[j - 1] ? 0 : 1));
      diagonal = above;
    }
  }
  return row[b.length];
}

// Uses the same 0.70 fuzzy-match floor as the capture side. An unrelated
// read is retained rather than being forced into a plausible-looking map.
export function canonicalMapName(raw) {
  const key = normalizeKey(raw);
  if (!key) return null;
  if (CANONICAL_MAP_LOOKUP[key]) return CANONICAL_MAP_LOOKUP[key];
  let best = null, score = 0;
  for (const map of CANONICAL_MAPS) {
    const mapKey = normalizeKey(map);
    const candidateScore = key.includes(mapKey) || mapKey.includes(key)
      ? 1 : 1 - levenshtein(key, mapKey) / Math.max(key.length, mapKey.length);
    if (candidateScore > score) { score = candidateScore; best = map; }
  }
  return score >= 0.70 ? best : null;
}
