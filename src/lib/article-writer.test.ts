/// <reference types="bun-types/test" />

import { describe, expect, it } from "bun:test";

import { buildSafeArticleHtml, selectAvailableWriterModels } from "./article-writer.server";

describe("safe AI article rendering", () => {
  it("escapes provider text, nofollows external sources, and adds internal links", () => {
    const html = buildSafeArticleHtml(
      "Confirmed facts <script>alert('x')</script>\n\n## Background\nA careful explanation.",
      "en",
      "Example News",
      "https://news.example/story?a=1&b=2",
      [{ slug: "related-story", title: "A related headline" }],
    );

    expect(html).toContain("&lt;script&gt;alert(&#39;x&#39;)&lt;/script&gt;");
    expect(html).not.toContain("<script>");
    expect(html).toContain('rel="nofollow noopener noreferrer"');
    expect(html).toContain('href="/en/articles/related-story"');
  });

  it("keeps only available fallback models in the configured preference order", () => {
    expect(
      selectAvailableWriterModels({
        data: [{ id: "kimi-k3" }, { id: "unlisted-model" }, { id: "gemini-3.7-flash" }],
      }),
    ).toEqual(["gemini-3.7-flash", "kimi-k3"]);
    expect(selectAvailableWriterModels({ error: "provider unavailable" })).toEqual([]);
  });
});