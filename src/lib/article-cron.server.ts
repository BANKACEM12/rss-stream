import { createClient } from "@supabase/supabase-js";

import type { Database } from "../integrations/supabase/types";

export function createArticleDbClient(timeoutMs = 10_000) {
  const url = process.env["SUPABASE_URL"];
  const key = process.env["SUPABASE_PUBLISHABLE_KEY"];
  if (!url || !key) throw new Error("Article database connection is unavailable.");

  return createClient<Database>(url, key, {
    global: {
      fetch: (input, init) => {
        const requestHeaders =
          typeof Request !== "undefined" && input instanceof Request ? input.headers : undefined;
        const headers = new Headers(requestHeaders);
        if (init?.headers) new Headers(init.headers).forEach((value, name) => headers.set(name, value));

        if (key.startsWith("sb_") && headers.get("Authorization") === `Bearer ${key}`) {
          headers.delete("Authorization");
        }
        headers.set("apikey", key);

        const signal =
          init?.signal ??
          (typeof Request !== "undefined" && input instanceof Request ? input.signal : undefined) ??
          AbortSignal.timeout(timeoutMs);
        return fetch(input, { ...init, headers, signal });
      },
    },
    auth: {
      storage: undefined,
      persistSession: false,
      autoRefreshToken: false,
    },
  });
}

export type ArticleDbClient = ReturnType<typeof createArticleDbClient>;

export async function getArticleCronDatabaseAccess() {
  const { supabaseAdmin } = await import("../integrations/supabase/client.server");
  const { data, error } = await supabaseAdmin
    .from("ingest_state")
    .select("cron_token,paused")
    .limit(1)
    .maybeSingle();

  if (error || !data) throw new Error("cron_database_unavailable");
  return { client: supabaseAdmin, token: data.cron_token, paused: data.paused };
}