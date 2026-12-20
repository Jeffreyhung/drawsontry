# Draw the Logo

Draw the logo from memory, get a similarity score, launch it into space (a shared canvas the code calls the tank).
Static front end in `public/`, community tank API in `worker/` (Cloudflare Worker + D1).

## Run locally

```bash
npm install
```

```bash
npm run dev
```

Local runs use `.dev.vars`, which turns the bot check off. Never set `ALLOW_NO_TURNSTILE` in production.

## Deploy to Cloudflare

1. Log in: `npx wrangler login`
2. Create the database: `npx wrangler d1 create draw-the-logo` and paste the printed `database_id` into `wrangler.jsonc`.
3. Create the tables: `npx wrangler d1 execute draw-the-logo --remote --file schema.sql`
4. In the Cloudflare dashboard, create a Turnstile widget for your domain. Put the **site key** in `public/config.json` (`siteKey`). It is public by design.
5. Deploy: `npm run deploy` (or connect this repo to the Worker in the dashboard so every push to `main` deploys).
6. Store the secrets. The Worker must exist first, which is why this comes after the deploy. You are prompted for each value; they are never written to disk and take effect without a redeploy:
   - `npx wrangler secret put TURNSTILE_SECRET` (the Turnstile secret key)
   - `npx wrangler secret put IP_SALT` (any long random string, e.g. from `openssl rand -hex 32`)

The Worker is named `drawsontry` in `wrangler.jsonc`; that must match the Worker's name in the dashboard. The D1 database is named `draw-the-logo`.

Until both secrets are set, sharing is refused (the site fails closed); drawing and the private tank still work.

Recommended extra: add a Cloudflare WAF rate limiting rule on `/api/*` as a second layer.

## Moderation

Three reports from different visitors hide a drawing automatically. To review or act by hand:

```bash
npx wrangler d1 execute draw-the-logo --remote --command "SELECT id, score, reports, hidden FROM drawings WHERE reports > 0"
```

```bash
npx wrangler d1 execute draw-the-logo --remote --command "UPDATE drawings SET hidden = 1 WHERE id = 123"
```

Set `hidden = 0` to restore a drawing that was reported unfairly.

## Limits (top of `worker/index.js`)

Minimum match to publish is `COMMUNITY_MIN_SCORE` in `public/score.js` (currently 0, meaning no requirement); 6 shares/hour and 20/day per visitor, 500/day site-wide, newest 20,000 drawings kept, 64 KB per request.
The community list is cached at the edge for 30 seconds.
Per-visitor request limits (30 reads and 10 writes per minute) are in `wrangler.jsonc`; 1000 reports/day site-wide.

## Credits

The handwriting font is [Gaegu](https://fonts.google.com/specimen/Gaegu), self-hosted in `public/fonts/` under the SIL Open Font License (see `public/fonts/LICENSE.txt`).

## Security settings that live outside this repo

Code cannot set these; check them once in the dashboards.

Cloudflare (zone `sontry.io`):
- SSL/TLS -> Edge Certificates: turn on **Always Use HTTPS**; set Minimum TLS Version to 1.2.
- SSL/TLS -> Overview: encryption mode **Full (strict)**.
- Security -> WAF: one rate limiting rule on `/api/*` (a second layer above the in-Worker limiter).
- DNS: no leftover records pointing at GitHub Pages or other old hosts.
- Account: two-factor authentication on; API tokens scoped to this Worker only.

GitHub:
- Settings -> Pages: **disabled** (the site is served by Cloudflare; Pages cannot run the API).
- Settings -> Branches: protect `main` (no force pushes), since every push to it deploys to production.
- Cloudflare's GitHub app limited to this repository.

## Graveyard orbit

`/graveyard-orbit` is a plain gallery of every visible drawing, newest first. It reads
`GET /api/archive` (newest page) and `GET /api/archive?page=N` (48 ids per page). Pages are
fixed id ranges, so there is a bounded set of edge-cache keys and no request reads more than
48 rows. Hidden drawings never appear, and each tile has a report link.

## Outer space

The main page shows a random 30 of everything adrift (`GET /api/drawings`), re-drawn by the
server every 30 seconds, plus the total. A drawing you just launched is always added to your
own view. The total is the id range minus hidden rows, so it needs no table scan; prefer
`UPDATE ... SET hidden = 1` over `DELETE` when moderating, or the total over-counts.

## Tests

```bash
npm test
```

- `test/score.test.js` checks the shared drawing validation and scoring.
- `test/site.test.js` starts the real Worker locally with `wrangler dev` and a throwaway
  database, then checks the pages, security headers, the API's refusals, launching, listing,
  reporting and the rate limit. It needs no Cloudflare account and no secrets.

GitHub Actions (`.github/workflows/test.yml`) runs the same tests plus a deploy dry run on
every push to `main` and every pull request, so a `wrangler` update can be tried in a pull
request first. Cloudflare still deploys every push to `main` whether or not the tests pass;
to make the tests a gate, protect `main` and require the `test` check.

Dependabot (`.github/dependabot.yml`) checks weekly for updates to `wrangler` and to the
pinned GitHub actions and opens one grouped pull request for each. It waits 7 days after a
release before proposing it. Merge one only when its `test` check is green; merging deploys.

