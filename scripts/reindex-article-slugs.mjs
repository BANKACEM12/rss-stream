import { mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { reindexArticleSlugs } from "../src/lib/article-slugs.mjs";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const dataDir = join(root, "src", "data");
const archiveDir = join(dataDir, "archive");
const archiveSlugMapDir = join(dataDir, "archive-slug-maps");
const readJson = (path, fallback) => {
  try {
    return JSON.parse(readFileSync(path, "utf8"));
  } catch {
    return fallback;
  }
};
const writeJson = (path, value) => writeFileSync(path, JSON.stringify(value));

const indexPath = join(dataDir, "archive-index.json");
const MAX_REPO_FILE_BYTES = 9_000_000;

const identityKey = (article) =>
  `${article.lang ?? ""}:${article.guid || article.id || article.title}:${article.link ?? ""}`;

function legacyOwnerRank(entry, oldSlug, previousIndex) {
  if (entry.path === join(dataDir, "articles.json")) return 0;
  if (entry.path === join(dataDir, "editorial.json")) return 1;
  const indexValue = previousIndex[`${entry.article.lang ?? ""}/${oldSlug}`] ?? previousIndex[oldSlug];
  const previousMonth = typeof indexValue === "string" ? indexValue.split("|")[0] : indexValue;
  if (entry.month && entry.month === previousMonth) return 2;
  return 3;
}

function addIndexCandidate(indexCandidates, key, month, canonical, value = month) {
  const candidates = indexCandidates.get(key) ?? [];
  candidates.push({ month, canonical, value });
  indexCandidates.set(key, candidates);
}

export function reindexArticleData({ dryRun = false } = {}) {
  const paths = [
    join(dataDir, "articles.json"),
    join(dataDir, "editorial.json"),
    ...readdirSync(archiveDir)
      .filter((name) => /^\d{4}-\d{2}\.json$/.test(name))
      .sort()
      .map((name) => join(archiveDir, name)),
  ];
  const records = paths.map((path) => ({ path, rows: readJson(path, []) }));
  const entries = records.flatMap(({ path, rows }) => {
    const month = path.match(/(\d{4}-\d{2})\.json$/)?.[1];
    return rows.map((article, order) => ({ path, month, order, article }));
  });
  const allArticles = entries.map(({ article }) => article);
  const previousIndex = readJson(indexPath, {});
  const protectedPaths = new Set(
    records
      .filter(({ path }) => path.includes(`${join("src", "data", "archive")}`) && statSync(path).size > MAX_REPO_FILE_BYTES)
      .map(({ path }) => path),
  );
  const originalSlugs = new Map(entries.map(({ article }) => [article, article.slug]));

  const { aliases } = reindexArticleSlugs(allArticles);
  const oldSlugGroups = new Map();
  const entriesByIdentity = new Map();
  for (const entry of entries) {
    const identity = identityKey(entry.article);
    const identityEntries = entriesByIdentity.get(identity) ?? [];
    identityEntries.push(entry);
    entriesByIdentity.set(identity, identityEntries);

    const oldSlug = originalSlugs.get(entry.article);
    if (!oldSlug) continue;
    const key = `${entry.article.lang ?? ""}/${oldSlug}`;
    const group = oldSlugGroups.get(key) ?? [];
    group.push(entry);
    oldSlugGroups.set(key, group);
  }

  let oldUrlCollisionGroups = 0;
  for (const [key, group] of oldSlugGroups) {
    const identities = new Set(group.map(({ article }) => identityKey(article)));
    if (identities.size > 1) oldUrlCollisionGroups += 1;
    const oldSlug = key.slice(key.indexOf("/") + 1);
    const winner = [...group].sort((a, b) => {
      const rankDifference =
        legacyOwnerRank(a, oldSlug, previousIndex) - legacyOwnerRank(b, oldSlug, previousIndex);
      if (rankDifference) return rankDifference;
      if (a.month && b.month && a.month !== b.month) return b.month.localeCompare(a.month);
      return a.order - b.order;
    })[0];
    if (!winner) continue;
    const winnerIdentity = identityKey(winner.article);
    const lang = String(winner.article.lang ?? "");

    for (const entry of group) {
      if (identityKey(entry.article) !== winnerIdentity || entry.article.lang !== winner.article.lang) {
        entry.article.legacy_slugs = (entry.article.legacy_slugs ?? []).filter(
          (legacySlug) => legacySlug !== oldSlug,
        );
        if (!entry.article.legacy_slugs.length) delete entry.article.legacy_slugs;
      }
    }
    if (winner.article.slug !== oldSlug) {
      for (const entry of entriesByIdentity.get(winnerIdentity) ?? []) {
        const legacySlugs = new Set(entry.article.legacy_slugs ?? []);
        legacySlugs.add(oldSlug);
        entry.article.legacy_slugs = [...legacySlugs];
      }
    }
  }

  const indexCandidates = new Map();
  const archiveSlugMaps = new Map();
  for (const { path, month, order, article } of entries) {
    if (!month || !path.includes(`${join("src", "data", "archive")}`)) continue;
    const lang = String(article.lang ?? "");
    const storedSlug = originalSlugs.get(article) || article.slug;
    if (protectedPaths.has(path)) {
      addIndexCandidate(indexCandidates, `${lang}/${article.slug}`, month, true, `${month}|map`);
      if (storedSlug !== article.slug && article.legacy_slugs?.includes(storedSlug)) {
        addIndexCandidate(indexCandidates, `${lang}/${storedSlug}`, month, false, `${month}|map`);
      }
      const monthMap = archiveSlugMaps.get(month) ?? {};
      monthMap[`${lang}/${article.slug}`] = `canonical|${storedSlug}|${order}`;
      archiveSlugMaps.set(month, monthMap);
    } else {
      addIndexCandidate(indexCandidates, `${lang}/${article.slug}`, month, true);
    }
    for (const legacySlug of article.legacy_slugs ?? []) {
      if (legacySlug !== article.slug && !protectedPaths.has(path)) {
        addIndexCandidate(indexCandidates, `${lang}/${legacySlug}`, month, false);
      } else if (legacySlug !== article.slug && protectedPaths.has(path)) {
        const monthMap = archiveSlugMaps.get(month) ?? {};
        if (!Object.hasOwn(monthMap, `${lang}/${legacySlug}`)) {
          monthMap[`${lang}/${legacySlug}`] = `alias|${article.slug}|${order}`;
        }
        archiveSlugMaps.set(month, monthMap);
        if (legacySlug !== storedSlug) {
          addIndexCandidate(indexCandidates, `${lang}/${legacySlug}`, month, false, `${month}|map`);
        }
      }
    }
  }

  const index = {};
  for (const [key, candidates] of indexCandidates) {
    const canonicalCandidates = candidates.filter(({ canonical }) => canonical);
    const pool = canonicalCandidates.length ? canonicalCandidates : candidates;
    const slug = key.slice(key.indexOf("/") + 1);
    const previousValue = previousIndex[key] ?? previousIndex[slug];
    const previousMonth = typeof previousValue === "string" ? previousValue.split("|")[0] : previousValue;
    const chosen =
      pool.find(({ month }) => month === previousMonth) ??
      [...pool].sort((a, b) => b.month.localeCompare(a.month))[0];
    if (chosen) index[key] = chosen.value;
  }

  const changed = entries.filter(
    ({ article }) => originalSlugs.get(article) !== article.slug,
  ).length;
  const archiveSlugMapSizes = Object.fromEntries(
    [...archiveSlugMaps].map(([month, slugMap]) => [
      month,
      Buffer.byteLength(JSON.stringify(slugMap)),
    ]),
  );
  const result = {
    rows: allArticles.length,
    changed,
    aliases: Object.keys(aliases).length,
    indexEntries: Object.keys(index).length,
    indexBytes: Buffer.byteLength(JSON.stringify(index)),
    archiveSlugMapBytes: Object.values(archiveSlugMapSizes).reduce((total, size) => total + size, 0),
    archiveSlugMapSizes,
    oldUrlCollisionGroups,
    protectedArchiveFiles: protectedPaths.size,
  };

  if (!dryRun) {
    for (const { path, rows } of records) {
      if (!protectedPaths.has(path)) writeJson(path, rows);
    }
    mkdirSync(archiveSlugMapDir, { recursive: true });
    for (const [month, slugMap] of archiveSlugMaps) {
      writeJson(join(archiveSlugMapDir, `${month}.json`), slugMap);
    }
    writeJson(indexPath, index);
    const metaPath = join(dataDir, "meta.json");
    const meta = readJson(metaPath, {});
    writeJson(metaPath, { ...meta, index_size: Object.keys(index).length });
  }
  return result;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const dryRun = process.argv.includes("--dry-run");
  const result = reindexArticleData({ dryRun });
  console.log(
    `${dryRun ? "Dry run" : "Reindexed"}: ${result.rows} records, ${result.changed} changed, ` +
      `${result.aliases} old paths retained, ${result.indexEntries} archive entries, ` +
      `${result.oldUrlCollisionGroups} old-path collisions resolved, ` +
      `${result.protectedArchiveFiles} large archive files preserved intact; ` +
      `${result.indexBytes} index bytes and ${result.archiveSlugMapBytes} sidecar bytes.`,
  );
}