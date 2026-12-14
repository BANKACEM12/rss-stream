const MAX_HEADLINE_LENGTH = 72;

export function slugifyHeadline(value, maxLength = MAX_HEADLINE_LENGTH) {
  const normalized = String(value ?? "")
    .toLowerCase()
    .normalize("NFKD")
    .replace(/[ـ\u00ad]/g, "")
    .replace(/\p{M}/gu, "")
    .replace(/[^\p{L}\p{N}\s-]/gu, " ")
    .trim()
    .replace(/[\s_-]+/g, "-")
    .replace(/^-+|-+$/g, "");

  if (normalized.length <= maxLength) return normalized;
  const cut = normalized.slice(0, maxLength);
  return (cut.includes("-") ? cut.replace(/-[^-]*$/, "") : cut).replace(/-+$/g, "");
}

function getSourceSlug(article) {
  const sourceName = slugifyHeadline(article.source_name ?? "", 36);
  if (sourceName) return sourceName;

  try {
    return slugifyHeadline(new URL(article.link).hostname.replace(/^www\./, ""), 36) || "source";
  } catch {
    return "source";
  }
}

function getLinkWords(article) {
  try {
    const pathname = new URL(article.link).pathname
      .split("/")
      .filter(Boolean)
      .filter((part) => !/^\d+$/.test(part))
      .join(" ");
    return slugifyHeadline(pathname, 36);
  } catch {
    return "";
  }
}

function identity(article, index) {
  const stableId = article.guid || article.id || `${article.title}:${index}`;
  return `${article.lang ?? ""}:${stableId}:${article.link ?? ""}`;
}

function existingLegacySlugs(article) {
  return Array.isArray(article.legacy_slugs)
    ? article.legacy_slugs.filter((slug) => typeof slug === "string" && slug)
    : [];
}

function dateSlug(article) {
  const value = String(article.published_at ?? "").slice(0, 10);
  return /^\d{4}-\d{2}-\d{2}$/.test(value) ? value : "";
}

function uniqueByIdentity(articles) {
  const unique = new Map();
  articles.forEach((article, index) => {
    const key = identity(article, index);
    const existing = unique.get(key);
    if (!existing) unique.set(key, { article, key, index });
  });
  return [...unique.values()];
}

function buildCandidates(items, base) {
  if (items.length === 1) return [[items[0], base]];

  const bySource = new Map();
  for (const item of items) {
    const source = getSourceSlug(item.article);
    const group = bySource.get(source) ?? [];
    group.push(item);
    bySource.set(source, group);
  }

  const candidates = [];
  for (const [source, sourceItems] of bySource) {
    for (const item of sourceItems) {
      const date = dateSlug(item.article);
      const suffix = sourceItems.length > 1 && date ? `${source}-${date}` : source;
      candidates.push([item, `${base}-${suffix}`]);
    }
  }

  const collisions = new Map();
  for (const [item, candidate] of candidates) {
    const group = collisions.get(candidate) ?? [];
    group.push(item);
    collisions.set(candidate, group);
  }

  return candidates.map(([item, candidate]) => {
    const sameCandidate = collisions.get(candidate) ?? [];
    if (sameCandidate.length === 1) return [item, candidate];

    const category = slugifyHeadline(item.article.category ?? "", 24);
    const linkWords = getLinkWords(item.article);
    const moreMeaning = [category, linkWords].filter(Boolean).join("-");
    return [item, moreMeaning ? `${candidate}-${moreMeaning}` : `${candidate}-edition`];
  });
}

/** Replace generated ID suffixes with headline slugs and meaningful collision context. */
export function reindexArticleSlugs(articles, previousAliases = {}) {
  const rows = articles.map((article, index) => ({ article, oldSlug: article.slug, index }));
  const unique = uniqueByIdentity(articles);
  const grouped = new Map();

  for (const item of unique) {
    const base = slugifyHeadline(item.article.title) || slugifyHeadline(item.article.source_name, 36) || "news-article";
    const groupKey = `${item.article.lang ?? ""}:${base}`;
    const group = grouped.get(groupKey) ?? [];
    group.push({ ...item, base });
    grouped.set(groupKey, group);
  }

  const slugByIdentity = new Map();
  const used = new Map();
  for (const group of grouped.values()) {
    const proposals = buildCandidates(group, group[0].base);
    for (const [item, proposal] of proposals) {
      const langKey = String(item.article.lang ?? "");
      const usedForLang = used.get(langKey) ?? new Set();
      let candidate = proposal;
      let edition = 2;
      while (usedForLang.has(candidate)) {
        candidate = `${proposal}-edition-${edition}`;
        edition += 1;
      }
      usedForLang.add(candidate);
      used.set(langKey, usedForLang);
      slugByIdentity.set(item.key, candidate);
    }
  }

  const aliasOwners = new Map();
  for (const item of unique) {
    const lang = String(item.article.lang ?? "");
    for (const legacySlug of existingLegacySlugs(item.article)) {
      const key = `${lang}/${legacySlug}`;
      if (legacySlug && !aliasOwners.has(key)) aliasOwners.set(key, item.key);
    }
  }
  for (const item of unique) {
    const oldSlug = item.article.slug;
    const newSlug = slugByIdentity.get(item.key) ?? (slugifyHeadline(item.article.title) || "news-article");
    const key = `${item.article.lang ?? ""}/${oldSlug}`;
    if (oldSlug && oldSlug !== newSlug && !aliasOwners.has(key)) aliasOwners.set(key, item.key);
  }

  const canonicalByOldSlug = new Map();
  for (const item of unique) {
    const lang = String(item.article.lang ?? "");
    const newSlug = slugByIdentity.get(item.key) ?? (slugifyHeadline(item.article.title) || "news-article");
    if (item.article.slug) {
      const oldKey = `${lang}/${item.article.slug}`;
      if (!canonicalByOldSlug.has(oldKey)) canonicalByOldSlug.set(oldKey, newSlug);
    }
    for (const legacySlug of existingLegacySlugs(item.article)) {
      const legacyKey = `${lang}/${legacySlug}`;
      if (legacySlug && aliasOwners.get(legacyKey) === item.key && !canonicalByOldSlug.has(legacyKey)) {
        canonicalByOldSlug.set(legacyKey, newSlug);
      }
    }
  }

  for (const row of rows) {
    const key = identity(row.article, row.index);
    const lang = String(row.article.lang ?? "");
    const slug = slugByIdentity.get(key) ?? (slugifyHeadline(row.article.title) || "news-article");
    const retained = new Set(
      existingLegacySlugs(row.article).filter(
        (legacySlug) =>
          legacySlug !== slug && aliasOwners.get(`${lang}/${legacySlug}`) === key,
      ),
    );
    if (
      row.oldSlug &&
      row.oldSlug !== slug &&
      aliasOwners.get(`${lang}/${row.oldSlug}`) === key
    ) {
      retained.add(row.oldSlug);
    }
    if (retained.size) row.article.legacy_slugs = [...retained];
    else delete row.article.legacy_slugs;
    row.article.slug = slug;
  }

  const aliases = {};
  const resolve = (scopedSlug) => {
    let value = scopedSlug;
    const visited = new Set();
    while (value && !visited.has(value)) {
      visited.add(value);
      const next = canonicalByOldSlug.get(value) ?? previousAliases[value];
      if (!next || next === value) break;
      const lang = value.slice(0, value.indexOf("/"));
      value = next.includes("/") ? next : `${lang}/${next}`;
    }
    return value.slice(value.indexOf("/") + 1);
  };

  for (const [oldKey, target] of Object.entries(previousAliases)) {
    const lang = oldKey.slice(0, oldKey.indexOf("/"));
    const canonical = resolve(target.includes("/") ? target : `${lang}/${target}`);
    if (oldKey !== `${lang}/${canonical}`) aliases[oldKey] = canonical;
  }
  for (const [oldKey, slug] of canonicalByOldSlug) {
    const lang = oldKey.slice(0, oldKey.indexOf("/"));
    if (oldKey !== `${lang}/${slug}` && !aliases[oldKey]) aliases[oldKey] = slug;
  }

  return { aliases, canonicalByOldSlug };
}

export function findArticleBySlug(articles, requestedSlug) {
  return (
    articles.find((article) => article.slug === requestedSlug) ??
    articles.find(
      (article) =>
        Array.isArray(article.legacy_slugs) && article.legacy_slugs.includes(requestedSlug),
    ) ??
    null
  );
}

export function applyArchiveSlugOverride(article, requestedSlug, mapping) {
  if (!article) return null;
  const [kind, counterpart] = String(mapping ?? "").split("|");
  if (!counterpart) return null;
  if (kind === "canonical") return { ...article, slug: requestedSlug };
  if (kind === "alias") return { ...article, slug: counterpart };
  return null;
}