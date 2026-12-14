import { createFileRoute } from "@tanstack/react-router";
import { z } from "zod";

import type { Json } from "@/integrations/supabase/types";
import { authenticateCronRequest } from "@/integrations/supabase/cron-auth";
import { CATEGORIES, LANGS } from "@/lib/i18n";
import { getArticleCronDatabaseAccess } from "@/lib/article-cron.server";

const HOT_ARTICLES_URL =
  "https://raw.githubusercontent.com/BANKACEM12/rss-stream/main/src/data/articles.json";

const feedArticleSchema = z
  .object({
    guid: z.string().min(1).max(512),
    slug: z.string().min(1).max(256),
    title: z.string().min(1).max(180),
    summary: z.string().max(6000).nullable().optional(),
    link: z.string().url(),
    source_name: z.string().min(1).max(256),
    source_url: z.string().max(2000).nullable().optional(),
    lang: z.enum(LANGS),
    category: z.enum(CATEGORIES),
    image_url: z.string().max(4000).nullable().optional(),
    keywords: z.array(z.string().max(100)).max(12).optional(),
    published_at: z.string().refine((value) => Number.isFinite(Date.parse(value))),
  })
  .transform((article) => ({
    ...article,
    summary: article.summary ?? null,
    source_url: article.source_url ?? null,
    image_url: article.image_url ?? null,
    keywords: article.keywords ?? [],
    published_at: new Date(article.published_at).toISOString(),
  }));

const feedBatchSchema = z.array(feedArticleSchema).max(4000);

export const Route = createFileRoute("/api/public/ingest")({
  server: {
    handlers: {
      POST: async ({ request }) => {
        const authFailure = await authenticateCronRequest(request);
        if (authFailure) return authFailure;

        let client: Awaited<ReturnType<typeof getArticleCronDatabaseAccess>>["client"];
        let cronToken: string;
        try {
          const access = await getArticleCronDatabaseAccess();
          if (access.paused) return Response.json({ error: "ingestion_paused" }, { status: 409 });
          client = access.client;
          cronToken = access.token;
        } catch {
          return Response.json({ error: "database_unavailable" }, { status: 503 });
        }

        let response: Response;
        try {
          response = await fetch(HOT_ARTICLES_URL, {
            headers: { accept: "application/json" },
            signal: AbortSignal.timeout(30_000),
          });
        } catch {
          return Response.json({ error: "news_source_unavailable" }, { status: 502 });
        }
        if (!response.ok) return Response.json({ error: "news_source_unavailable" }, { status: 502 });

        let raw: unknown;
        try {
          raw = await response.json();
        } catch {
          return Response.json({ error: "news_source_invalid" }, { status: 502 });
        }
        const parsedBatch = feedBatchSchema.safeParse(raw);
        if (!parsedBatch.success) {
          return Response.json({ error: "news_source_invalid" }, { status: 502 });
        }

        let changed = 0;
        for (let offset = 0; offset < parsedBatch.data.length; offset += 1000) {
          const batch = parsedBatch.data.slice(offset, offset + 1000);
          const { data, error } = await client.rpc("sync_ingested_articles", {
            p_token: cronToken,
            p_articles: batch as unknown as Json,
          });
          if (error) {
            console.error("[ingest] article sync failed", error.code);
            return Response.json({ error: "article_sync_failed" }, { status: 503 });
          }
          changed += data ?? 0;
        }

        return Response.json({ ok: true, received: parsedBatch.data.length, changed });
      },
    },
  },
});