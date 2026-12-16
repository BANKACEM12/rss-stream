DROP POLICY "Anyone can read articles" ON public.articles;
CREATE POLICY "Anyone can read published articles"
  ON public.articles
  FOR SELECT
  TO anon, authenticated
  USING (published_at <= now());