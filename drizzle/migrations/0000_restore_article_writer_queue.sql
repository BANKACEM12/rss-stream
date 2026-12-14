CREATE INDEX IF NOT EXISTS articles_body_queue_priority_idx
  ON public.articles (body_attempts ASC, published_at DESC)
  WHERE body IS NULL OR btrim(body) = '';

CREATE OR REPLACE FUNCTION public.verify_article_cron_token(p_token uuid)
RETURNS boolean
LANGUAGE sql
SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $$
  SELECT EXISTS (
    SELECT 1
    FROM public.ingest_state AS state
    WHERE state.cron_token = p_token
      AND state.paused = false
  );
$$;
REVOKE ALL ON FUNCTION public.verify_article_cron_token(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.verify_article_cron_token(uuid) TO anon;

CREATE OR REPLACE FUNCTION public.claim_article_bodies(p_token uuid, p_limit integer DEFAULT 3)
RETURNS SETOF public.articles
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $$
DECLARE
  claim_limit integer;
BEGIN
  IF NOT public.verify_article_cron_token(p_token) THEN
    RAISE EXCEPTION 'Invalid cron token' USING ERRCODE = '42501';
  END IF;

  claim_limit := LEAST(GREATEST(COALESCE(p_limit, 3), 1), 3);

  RETURN QUERY
  WITH candidates AS (
    SELECT article.id
    FROM public.articles AS article
    WHERE (article.body IS NULL OR btrim(article.body) = '')
      AND (
        article.body_started_at IS NULL
        OR article.body_started_at < now() - interval '30 minutes'
      )
    ORDER BY article.body_attempts ASC, article.published_at DESC
    FOR UPDATE SKIP LOCKED
    LIMIT claim_limit
  )
  UPDATE public.articles AS article
  SET body_started_at = now(),
      body_attempts = article.body_attempts + 1
  FROM candidates
  WHERE article.id = candidates.id
  RETURNING article.*;
END;
$$;
REVOKE ALL ON FUNCTION public.claim_article_bodies(uuid, integer) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.claim_article_bodies(uuid, integer) TO anon;

CREATE OR REPLACE FUNCTION public.save_article_body(
  p_token uuid,
  p_article_id uuid,
  p_body text,
  p_model text
)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $$
DECLARE
  updated_rows integer;
BEGIN
  IF NOT public.verify_article_cron_token(p_token) THEN
    RAISE EXCEPTION 'Invalid cron token' USING ERRCODE = '42501';
  END IF;
  IF p_body IS NULL OR length(btrim(p_body)) < 100 OR length(p_body) > 60000 THEN
    RAISE EXCEPTION 'Article body length is invalid' USING ERRCODE = '22023';
  END IF;
  IF p_model IS NULL OR length(p_model) > 120 THEN
    RAISE EXCEPTION 'Model name is invalid' USING ERRCODE = '22023';
  END IF;

  UPDATE public.articles AS article
  SET body = p_body,
      body_model = p_model,
      body_generated_at = now(),
      body_started_at = NULL
  WHERE article.id = p_article_id
    AND (article.body IS NULL OR btrim(article.body) = '')
    AND article.body_started_at >= now() - interval '30 minutes';

  GET DIAGNOSTICS updated_rows = ROW_COUNT;
  RETURN updated_rows = 1;
END;
$$;
REVOKE ALL ON FUNCTION public.save_article_body(uuid, uuid, text, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.save_article_body(uuid, uuid, text, text) TO anon;

CREATE OR REPLACE FUNCTION public.sync_ingested_articles(p_token uuid, p_articles jsonb)
RETURNS integer
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $$
DECLARE
  changed_rows integer;
BEGIN
  IF NOT public.verify_article_cron_token(p_token) THEN
    RAISE EXCEPTION 'Invalid cron token' USING ERRCODE = '42501';
  END IF;
  IF p_articles IS NULL
     OR jsonb_typeof(p_articles) <> 'array'
     OR jsonb_array_length(p_articles) > 1000 THEN
    RAISE EXCEPTION 'Article batch is invalid' USING ERRCODE = '22023';
  END IF;

  INSERT INTO public.articles (
    guid, slug, title, summary, link, source_name, source_url,
    lang, category, image_url, keywords, published_at
  )
  SELECT
    incoming.guid, incoming.slug, incoming.title, incoming.summary,
    incoming.link, incoming.source_name, incoming.source_url,
    incoming.lang, incoming.category, incoming.image_url,
    COALESCE(incoming.keywords, ARRAY[]::text[]), incoming.published_at
  FROM jsonb_to_recordset(p_articles) AS incoming(
    guid text, slug text, title text, summary text, link text, source_name text,
    source_url text, lang text, category text, image_url text,
    keywords text[], published_at timestamptz
  )
  ON CONFLICT (guid) DO UPDATE
  SET slug = EXCLUDED.slug,
      title = EXCLUDED.title,
      summary = EXCLUDED.summary,
      link = EXCLUDED.link,
      source_name = EXCLUDED.source_name,
      source_url = EXCLUDED.source_url,
      lang = EXCLUDED.lang,
      category = EXCLUDED.category,
      image_url = EXCLUDED.image_url,
      keywords = EXCLUDED.keywords,
      published_at = EXCLUDED.published_at
  WHERE (public.articles.slug, public.articles.title, public.articles.summary,
         public.articles.link, public.articles.source_name, public.articles.source_url,
         public.articles.lang, public.articles.category, public.articles.image_url,
         public.articles.keywords, public.articles.published_at)
    IS DISTINCT FROM
        (EXCLUDED.slug, EXCLUDED.title, EXCLUDED.summary, EXCLUDED.link,
         EXCLUDED.source_name, EXCLUDED.source_url, EXCLUDED.lang, EXCLUDED.category,
         EXCLUDED.image_url, EXCLUDED.keywords, EXCLUDED.published_at);

  GET DIAGNOSTICS changed_rows = ROW_COUNT;
  UPDATE public.ingest_state
  SET last_run_at = now(), last_error = NULL
  WHERE cron_token = p_token;
  RETURN changed_rows;
END;
$$;
REVOKE ALL ON FUNCTION public.sync_ingested_articles(uuid, jsonb) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.sync_ingested_articles(uuid, jsonb) TO anon;