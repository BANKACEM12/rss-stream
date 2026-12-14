import { createFileRoute } from "@tanstack/react-router";
import { z } from "zod";

import { authenticateCronRequest } from "@/integrations/supabase/cron-auth";
import { getArticleCronDatabaseAccess } from "@/lib/article-cron.server";
import { generateArticleBody, getAvailableWriterModels } from "@/lib/article-writer.server";

export const Route = createFileRoute("/api/public/generate-articles")({
  server: {
    handlers: {
      POST: async ({ request }) => {
        const authFailure = await authenticateCronRequest(request);
        if (authFailure) return authFailure;

        let client: Awaited<ReturnType<typeof getArticleCronDatabaseAccess>>["client"];
        let cronToken: string;
        try {
          const access = await getArticleCronDatabaseAccess();
          if (access.paused) return Response.json({ error: "article_generation_paused" }, { status: 409 });
          client = access.client;
          cronToken = access.token;
        } catch {
          return Response.json({ error: "database_unavailable" }, { status: 503 });
        }

        const requestBody: unknown = await request.json().catch(() => ({}));
        const input = z
          .object({ limit: z.coerce.number().int().min(1).max(3).optional() })
          .passthrough()
          .safeParse(requestBody);
        if (!input.success) return Response.json({ error: "invalid_request" }, { status: 400 });
        const limit = input.data.limit ?? 3;

        const availableModels = await getAvailableWriterModels();
        if (!availableModels.length) {
          return Response.json(
            { ok: false, skipped: true, reason: "provider_unavailable" },
            { status: 503 },
          );
        }

        const { data: claimedRows, error } = await client.rpc("claim_article_bodies", {
          p_token: cronToken,
          p_limit: limit,
        });
        if (error) {
          console.error("[article-writer] claim failed", error.code);
          return Response.json({ error: "queue_unavailable" }, { status: 503 });
        }

        const results = await Promise.all(
          (claimedRows ?? []).map(async (article) => {
            try {
              const generated = await generateArticleBody(client, article, availableModels);
              const { data: saved, error: saveError } = await client.rpc("save_article_body", {
                p_token: cronToken,
                p_article_id: article.id,
                p_body: generated.body,
                p_model: generated.model,
              });
              if (saveError || saved !== true) {
                console.error("[article-writer] save failed", saveError?.code ?? "not_saved");
                return { ok: false as const, model: generated.model };
              }
              return { ok: true as const, model: generated.model };
            } catch (writeError) {
              const reason = writeError instanceof Error ? writeError.message : "generation_failed";
              console.warn("[article-writer] article failed", article.id, reason);
              return { ok: false as const, model: null };
            }
          }),
        );

        const models = results.flatMap((result) => (result.ok && result.model ? [result.model] : []));
        return Response.json({
          ok: true,
          claimed: results.length,
          generated: results.filter((result) => result.ok).length,
          failed: results.filter((result) => !result.ok).length,
          models,
        });
      },
    },
  },
});