# Calorie Track

A small self-hosted calorie and macro tracker. You log what you eat with
calories, protein, carbs and fat, and it adds them up into a daily total
measured against your goals.
Each day starts empty, and previous days stay browsable with the ‹ › arrows.

- Multiple users, identified by Cloudflare Access (no separate login)
- Zero dependencies: plain Node (>= 18) and one static page
- Data lives in `data/db.json` (gitignored)
- Foods you've logged before autocomplete and fill in their macros
- **Ask AI**: type a food ("2 eggs", "150g chicken breast") and it fills in the macros,
  using the Claude Code CLI on the server (your Claude subscription, no API key)
- Light/dark theme follows the device; prompts to install as a home-screen app

## Run locally

```bash
DEV_USER=me@example.com npm start   # http://127.0.0.1:4100
```

Env vars: `PORT` (default 4100), `HOST` (default 127.0.0.1), `DATA_FILE`
(default `./data/db.json`), `DEV_USER` (email to act as when running locally),
`OWNER_EMAIL` (who gets data from before users existed; default: first sign-in).

## Users

Each person's entries and goals are keyed by the email Cloudflare Access sends
in the `Cf-Access-Authenticated-User-Email` header. To add someone, add their
email to the Access policy for the hostname; they get a fresh, empty tracker
on first visit. The server binds to localhost so only `cloudflared` can reach
it, which is what makes trusting that header safe. Don't expose port 4100
directly. Requests without the header get a 401.

Locally there's no Access, so run `DEV_USER=you@example.com npm start`.

## Deploy (Raspberry Pi + Cloudflare Tunnel)

```bash
git clone https://github.com/ZayanMA/calorie-track.git ~/calorie-track
sudo cp ~/calorie-track/deploy/calorie-track.service /etc/systemd/system/
sudo systemctl daemon-reload && sudo systemctl enable --now calorie-track
```

Add an ingress rule to `/etc/cloudflared/config.yml`, above the catch-all rule:

```yaml
  - hostname: calories.zayan.uk
    service: http://localhost:4100
```

Then create the DNS route and restart the tunnel:

```bash
cloudflared tunnel route dns <tunnel-name> calories.zayan.uk
sudo systemctl restart cloudflared
```

The app has no login of its own. Put the hostname behind a Cloudflare Access
application.

Update: `cd ~/calorie-track && git pull && sudo systemctl restart calorie-track`.

### Ask AI (Claude Code CLI)

The lookup shells out to `claude -p` as the service user, so that user needs
the Claude Code CLI installed and logged in to your Claude account. As that
user (not root), run:

```bash
bash ~/calorie-track/deploy/setup-ai.sh
```

It installs the CLI if missing, signs you in if needed, and runs a real lookup
the same way the server does. Then `sudo systemctl restart calorie-track`.
Check it any time with `npm run check-ai -- "2 eggs"`.

The server finds `claude` on PATH or in `~/.local/bin`; set `CLAUDE_BIN` if
it lives elsewhere. `AI_MODEL` picks the model (default `sonnet`),
`AI_TIMEOUT_MS` the timeout (default 60000). Results are cached in memory.

## API

| Method | Path | |
|---|---|---|
| GET | `/api/entries?date=YYYY-MM-DD` | entries for a day |
| POST | `/api/entries` | `{name, date, eatenAt?, calories, protein, carbs, fat}`, eatenAt defaults to now |
| PUT / DELETE | `/api/entries/:id` | edit / remove |
| GET / PUT | `/api/goals` | daily targets |
| GET | `/api/foods` | recently used foods |
| POST | `/api/lookup` | `{query}` → AI estimate `{name, serving, calories, protein, carbs, fat}` |
