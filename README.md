# 🔍 AI Job Hunter

[![CI](https://github.com/lvfranek/ai-job-hunter/actions/workflows/ci.yml/badge.svg)](https://github.com/lvfranek/ai-job-hunter/actions/workflows/ci.yml)

Scrapes five German job boards, rates your chance at every job with an LLM and writes a cover
letter for the ones you like. Works for any profession, not just software.

![AI Job Hunter](public/aijobhunter.jpeg)

## Tech Stack

| Area     | Choice                                                                                                                         |
| -------- | ------------------------------------------------------------------------------------------------------------------------------ |
| Frontend | Next.js 16, React 19, TypeScript, Tailwind CSS 4                                                                               |
| Database | Supabase (Postgres, RLS)                                                                                                       |
| Scraping | Apify (Indeed, LinkedIn, Xing, Stepstone, Arbeitsagentur)                                                                      |
| AI       | OpenRouter: `claude-haiku-5.5` (scoring, thinking off), `qwen3-next-80b-a3b-instruct` (CV parsing), answers validated with Zod |
| Quality  | Vitest (274 tests), GitHub Actions, an eval with the real model                                                                |
| Hosting  | Vercel                                                                                                                         |

## How Scoring Works

Asked for a score in one go, an LLM is too optimistic: it lists what matches and skips the
gaps. So scoring runs in three steps, and everything that can rule a job out is decided by code.

```mermaid
flowchart LR
    A[Job posting] --> B[1. LLM reads the whole posting:<br/>must-haves, nice-to-haves, years,<br/>degree, work model, countries]
    B --> C[2. Code checks the facts<br/>against your preferences]
    C -->|anything rules it out| L[Low, with the reason]
    C -->|nothing does| D[3. LLM compares the must-haves<br/>with your profile, proposes a tier]
    D --> E[Code verifies every quoted proof<br/>and caps the tier]
    E --> F[Low / Fair / Good / Very good<br/>+ your biggest gap]
```

- **Step 1** never sees your profile, and its answer is stored per job: changing your preferences
  re-checks the facts without reading every posting again. The posting's text wins over its label:
  "Homeoffice möglich" without office days counts as remote (marked as not certain); fixed office
  days make it hybrid.
- **Step 2** is plain code: work model (remote / hybrid / on-site), the cities you'd commute to
  (never for remote jobs), remote jobs limited to another country, contract form, working time,
  senior roles, required years (in the field), a mandatory degree, languages.
- **Step 3** only runs for jobs nothing ruled out. If the model says you know Kubernetes, it has
  to quote the line in your profile that proves it; code checks that quote word for word. What
  isn't in your Strong or Basics list you can't do: a must-have neither covers makes the job Low
  (synonyms and translations count, everyday skills like MS Office never count against you). Very
  good needs every must-have in your Strong list. The model's tier can only lower the result,
  never raise it.

## Evaluation

30 made-up postings with traps (a working-student job hidden in the text, home office mentioned
only at the very end), each scored 3 times by the real model.

| Right tier | Same tier in all 3 runs | Cost per job |
| ---------- | ----------------------- | ------------ |
| 98 %       | 93 %                    | $0.0004      |

What it found and how it works: [eval/README.md](eval/README.md).

## Features

- **One scan, five boards** — Indeed, LinkedIn, Xing, Stepstone and the Arbeitsagentur.
- **Chance tiers** — every job gets Low, Fair, Good or Very good, with the reasons and your biggest gap on the card.
- **Work model** — remote, hybrid and on-site each on or off; commute cities with their own radius, and the country you work from for remote jobs.
- **Cover letters** — one click writes a German or English letter, checked for invented claims, as a Word file.
- **CV import** — fills in your skills and contact details from a CV. The file isn't stored.
- **Application tracker** — every application in one list, added from the dashboard, by hand or from CSV.
- **Keyword stats** — shows which search keywords actually find jobs worth applying to.
- **Daily automation** — scrapes and scores every night in the cloud, rotates through your keyword packs and sends the new good jobs to Telegram. Start time and packs are set in the app.
- **Scheduled scans** — a cron endpoint for your own scheduler, posts new good matches to a webhook.

## Live Demo

[ai-job-hunter-rosy.vercel.app](https://ai-job-hunter-rosy.vercel.app/): runs on sample data,
nothing you do is saved.

## ⚙️ Installation

**Prerequisites:** Node.js 20.9+, a [Supabase](https://supabase.com) project, and
[Apify](https://apify.com) and [OpenRouter](https://openrouter.ai) accounts for real scraping and
scoring.

1. Clone and install:

   ```bash
   git clone https://github.com/lvfranek/ai-job-hunter.git
   cd ai-job-hunter
   npm install
   ```

2. Run every file in `supabase/migrations/` in order (Supabase SQL editor or `supabase db push`).

3. Copy the env file and fill in your Supabase URL, service role key and login email:

   ```bash
   cp .env.local.example .env.local
   ```

4. Generate the two secrets and put them in `.env.local`:

   ```bash
   # CREDENTIALS_ENCRYPTION_KEY
   openssl rand -hex 32
   # AUTH_PASSWORD_HASH (your login password)
   node -e "const c=require('crypto');const s=c.randomBytes(16).toString('hex');c.scrypt(process.argv[1],s,64,(e,k)=>console.log(s+':'+k.toString('hex')))" "your-password"
   ```

5. Start the app, log in, and add your Apify and OpenRouter keys under Settings → API Keys:

   ```bash
   npm run dev
   ```

## Job profiles

Looking for two kinds of work? The button under the logo switches between job profiles. Each has its
own keywords, scoring preferences, cover letter profile, jobs and statistics; API keys and the
application tracker are shared. A job belongs to the profile that found it first. Scheduled runs take
one profile per call: `POST /api/cron/scrape?profile=<name>` (without it, the first one).

## Daily automation

Scraping Settings → Automation scrapes and scores every job profile once a day, entirely in the
cloud. It's off until you switch it on. Each day takes the keyword packs that haven't run for the
longest.

Setup: run migrations `043` and `044`, then add two secrets in the Supabase SQL editor:

```sql
SELECT vault.create_secret('https://<your app>', 'automation_app_url');
SELECT vault.create_secret('<CRON_SECRET>', 'automation_cron_secret');
```

Every 5 minutes the database checks whether a run is due and only then calls
`POST /api/cron/automation`, which does one step per call (scrape one pack, or score one profile).
For a Telegram message with the new good jobs, create a bot with @BotFather, paste its token in the
Automation section, click "Open Telegram" and press Start. A test message confirms the connection.

## Environment Variables

| Variable                     | Description                                 | Required           |
| ---------------------------- | ------------------------------------------- | ------------------ |
| `NEXT_PUBLIC_SUPABASE_URL`   | Supabase project URL                        | Yes                |
| `SUPABASE_SERVICE_ROLE_KEY`  | Supabase service role key (server only)     | Yes                |
| `AUTH_EMAIL`                 | Login email                                 | Yes                |
| `AUTH_PASSWORD_HASH`         | `salt:hash` of your password                | Yes                |
| `CREDENTIALS_ENCRYPTION_KEY` | Encrypts the API keys saved in Settings     | Yes                |
| `OPENROUTER_API_KEY`         | OpenRouter key                              | Or in Settings     |
| `APIFY_API_KEY`              | Apify token                                 | Or in Settings     |
| `APIFY_SCRAPER_*`            | Apify actor id per job board                | Or in Settings     |
| `CRON_SECRET`                | Bearer token for the `/api/cron/*` routes   | For scheduled runs |
| `NOTIFICATION_WEBHOOK_URL`   | Gets new good matches after a scheduled run | No                 |

## Tests

```bash
npm test       # unit tests: tier rules, parsers, filters, CSV import, …
npm run eval   # the eval above, with the real model (~3 cents)

# Your own ratings: compare the app's tiers with how you rated jobs by hand.
npm run eval:ratings -- ~/ratings.json          # tiers stored in the database
npm run eval:ratings -- ~/ratings.json --live   # score those jobs again now, saves nothing
```

The ratings file maps a job id to your verdict,
`{ "<jobs.id>": { "urteil": "bewerben" | "vielleicht" | "nein", "grund": "..." } }`. It is
personal data: keep it outside the repo (the script refuses a file inside it) and never commit
it. The script prints a confusion matrix, the share of "nein" among Very good and Good, and the
share of "bewerben"/"vielleicht" among Low.

Unit tests, lint, typecheck and build run in CI on every push.

## Deployment

Connect the repo to Vercel and set the same env variables. Reuse the secrets you generated
locally: new ones lock you out and make saved API keys unreadable.

## Security Considerations

- One login (scrypt-hashed password, rate limited) protects every page and API route.
- All database access is server-side, and RLS is on for every table.
- API keys saved in Settings are encrypted with AES-256-GCM.
- CSP, HSTS and the other security headers are set in `next.config.ts`.

## Limitations

- Single user: no sign-up, the RLS policies are pinned to one user id.
- Scraping depends on third-party Apify actors. When a board changes, its results drop until the
  actor is fixed.
- Germany, Austria and Switzerland only (place data and prompts).

## License

MIT, see [LICENSE](LICENSE). The place data in `src/lib/geo/places-dach.json` comes from
[GeoNames](https://www.geonames.org) under CC BY 4.0.
