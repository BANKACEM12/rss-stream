<!-- LOVABLE:BEGIN -->
> [!IMPORTANT]
> This project is connected to [Lovable](https://lovable.dev). Avoid rewriting
> published git history — force pushing, or rebasing/amending/squashing commits
> that are already pushed — as it rewrites history on Lovable's side and the
> user will likely lose their project history.
>
> Commits you push to the connected branch sync back to Lovable and show up in
> the editor, so keep the branch in a working state.
<!-- LOVABLE:END -->

Sitemap URLs must use the configured public site origin, never the incoming request host, so preview domains are not exposed to search engines.

Every RSS ingest reindexes headline URLs; small files keep retired slugs on articles, while oversized archive files use month-specific sidecar maps so old paths still redirect without rewriting those files.

Scheduled ingestion and article generation use authenticated TanStack Start handlers under `/api/public/`, with database writes guarded by token-checking RPCs, because cron calls HTTP routes without a user session.

Public article reads are limited to rows whose publication time has arrived, so future-dated stories stay private until publication.
