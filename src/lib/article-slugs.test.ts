/// <reference types="bun-types/test" />

import { describe, expect, it } from "bun:test";

import {
  applyArchiveSlugOverride,
  findArticleBySlug,
  reindexArticleSlugs,
  slugifyHeadline,
} from "./article-slugs.mjs";

describe("readable article slugs", () => {
  it("keeps headline words and removes punctuation and Arabic diacritics", () => {
    expect(slugifyHeadline("أخبارٌ عاجلة: العالم! 2026")).toBe("اخبار-عاجلة-العالم-2026");
  });

  it("does not append an ID to a unique headline", () => {
    const [article] = [{
      guid: "en:generated-id",
      slug: "old-headline-7x4p9",
      title: "A clear headline for readers",
      source_name: "BBC News",
      lang: "en",
      published_at: "2026-11-05T10:00:00.000Z",
    }];
    reindexArticleSlugs([article]);
    expect(article.slug).toBe("a-clear-headline-for-readers");
  });

  it("uses publisher context for duplicate headlines and keeps old URLs as aliases", () => {
    const first = {
      guid: "en:first",
      slug: "shared-headline-random1",
      title: "Shared headline",
      source_name: "BBC News",
      lang: "en",
      published_at: "2026-11-05T10:00:00.000Z",
    };
    const second = {
      guid: "en:second",
      slug: "shared-headline-random2",
      title: "Shared headline",
      source_name: "Reuters",
      lang: "en",
      published_at: "2026-11-05T10:00:00.000Z",
    };
    const { aliases } = reindexArticleSlugs([first, second]);
    expect(first.slug).toBe("shared-headline-bbc-news");
    expect(second.slug).toBe("shared-headline-reuters");
    expect(aliases["en/shared-headline-random1"]).toBe(first.slug);
    expect(aliases["en/shared-headline-random2"]).toBe(second.slug);
  });

  it("keeps earlier readable-path aliases on the article through another reindex", () => {
    const article = {
      guid: "en:kept-alias",
      slug: "outdated-generated-7x4p9",
      legacy_slugs: ["older-readable-headline"],
      title: "A newer readable headline",
      source_name: "BBC News",
      lang: "en",
    };

    const { aliases } = reindexArticleSlugs([article]);

    expect(article.legacy_slugs).toEqual([
      "older-readable-headline",
      "outdated-generated-7x4p9",
    ]);
    expect(aliases["en/older-readable-headline"]).toBe("a-newer-readable-headline");
    expect(aliases["en/outdated-generated-7x4p9"]).toBe("a-newer-readable-headline");
  });

  it("assigns a colliding old path to its first article only", () => {
    const first = {
      guid: "en:first-collision",
      slug: "shared-old-path-1x2y3z",
      legacy_slugs: [] as string[],
      title: "First story",
      source_name: "BBC News",
      lang: "en",
    };
    const second = {
      guid: "en:second-collision",
      slug: "shared-old-path-1x2y3z",
      legacy_slugs: [] as string[],
      title: "Second story",
      source_name: "Reuters",
      lang: "en",
    };

    const { aliases } = reindexArticleSlugs([first, second]);

    expect(aliases["en/shared-old-path-1x2y3z"]).toBe(first.slug);
    expect(first.legacy_slugs).toContain("shared-old-path-1x2y3z");
    expect(second.legacy_slugs ?? []).not.toContain("shared-old-path-1x2y3z");
  });

  it("resolves legacy URLs but never lets an alias shadow a current slug", () => {
    const aliased = {
      slug: "current-story-name",
      legacy_slugs: ["retired-story-name"],
      title: "Current story",
    };
    const direct = { slug: "retired-story-name", title: "Another current story" };

    expect(findArticleBySlug([aliased], "retired-story-name")).toBe(aliased);
    expect(findArticleBySlug([aliased, direct], "retired-story-name")).toBe(direct);
  });

  it("maps both old and canonical archive URLs to the same stored article", () => {
    const storedArticle = { slug: "old-stored-slug", title: "Archived story" };

    expect(applyArchiveSlugOverride(storedArticle, "old-stored-slug", "alias|new-headline|4")).toEqual({
      slug: "new-headline",
      title: "Archived story",
    });
    expect(applyArchiveSlugOverride(storedArticle, "new-headline", "canonical|old-stored-slug|4")).toEqual({
      slug: "new-headline",
      title: "Archived story",
    });
  });
});