# AI Ticket System

An AI-powered support-ticket triage system:

- **AI triage pipeline** using **Gemini** to classify every incoming ticket's priority, category, tags, and required skills — with a deterministic heuristic fallback if no API key is configured, so the pipeline never blocks.
- **Event-driven pipeline with Inngest** — ticket creation publishes a `ticket/created` event; triage, persistence, and assignment run as independent, retryable steps decoupled from the HTTP request/response cycle. If Inngest isn't running, the same pipeline runs **inline** in-process, so tickets never get stuck in `open`.
- **RBAC + JWT auth across 3 permission tiers** (`user` → `moderator` → `admin`), guarding every REST endpoint.
- **Regex-based skill-to-moderator alignment** — each moderator has a skill profile; tickets are routed to the best-matching, least-loaded moderator using word-boundary regex matching against AI-derived required skills/tags/category.
- **Ticket conversations** — requesters and staff can comment on tickets.
- **Tested** — 8 end-to-end API tests (`node:test` + `supertest`) run in CI.

## Stack

Node.js 18+, Express, Inngest, `@google/genai` (Google Gen AI SDK for Gemini), `jsonwebtoken`, `bcryptjs`; tests with `node:test` and `supertest`. Data lives in an in-memory store (`src/config/db.js`) so the whole thing runs with zero external services — swap that one module for a real DB adapter when you're ready for production.

## Project layout

```
src/
  config/         roles + in-memory "database"
  middleware/      JWT auth + RBAC guards
  routes/          auth, users, tickets REST endpoints
  services/        aiTriage.js (Gemini + heuristic), moderatorAssignment.js (regex engine),
                   triagePipeline.js (the 4-step pipeline shared by Inngest and inline mode)
  inngest/         client + event-driven functions (triage, notify)
  utils/seed.js    demo accounts + tickets (SEED_DEMO=1)
  demo.js          `npm run demo` launcher
  server.js        Express app entry point (exports the app for tests)
test/              API tests
```

## Quickstart

### Fastest: demo mode (no Inngest, no API key)

```bash
npm install
npm run demo
```

This boots the API with demo data and in-process triage:

```
[seed] Demo data loaded: 1 admin, 3 moderators, 1 user, 4 triaged tickets.
[seed] Log in as admin@demo.local / user@demo.local with password "demo-password".
AI Ticket System listening on http://localhost:3000
Triage mode:                 inline
```

Moderators `moderator1@demo.local` (billing), `moderator2@demo.local` (auth/security) and `moderator3@demo.local` (infra/api/frontend) share the same demo password. The seeded tickets are already routed to them by skill.

### Full setup with Inngest

```bash
npm install
cp .env.example .env
# optionally add a real GEMINI_API_KEY to .env — otherwise the heuristic
# fallback classifier is used automatically
npm run dev
```

In a second terminal, run the Inngest Dev Server so you can watch the pipeline execute step-by-step (if you skip this, ticket creation logs `Inngest unreachable` and triage runs inline instead):

```bash
npx inngest-cli dev
```

Open the Inngest dashboard it prints (usually `http://localhost:8288`) to see each `ticket/created` run broken into its retryable steps.

## Walkthrough

**1. Register the first account (auto-promoted to admin):**

```bash
curl -X POST http://localhost:3000/api/auth/register \
  -H 'Content-Type: application/json' \
  -d '{"name":"Ada Admin","email":"ada@example.com","password":"supersecret1"}'
```

Save the returned `token` as `ADMIN_TOKEN`.

**2. Register a moderator, then have the admin give them a skill profile:**

```bash
curl -X POST http://localhost:3000/api/auth/register \
  -H 'Content-Type: application/json' \
  -d '{"name":"Mo Derator","email":"mo@example.com","password":"supersecret1"}'
# -> save the returned user.id as MOD_ID

curl -X PATCH http://localhost:3000/api/users/$MOD_ID/role \
  -H "Authorization: Bearer $ADMIN_TOKEN" -H 'Content-Type: application/json' \
  -d '{"role":"moderator"}'

curl -X PUT http://localhost:3000/api/users/$MOD_ID/skills \
  -H "Authorization: Bearer $ADMIN_TOKEN" -H 'Content-Type: application/json' \
  -d '{"skills":["billing","refunds","payments"],"maxLoad":5}'
```

**3. Register a regular user and file a ticket:**

```bash
curl -X POST http://localhost:3000/api/auth/register \
  -H 'Content-Type: application/json' \
  -d '{"name":"Uma User","email":"uma@example.com","password":"supersecret1"}'
# -> save token as USER_TOKEN

curl -X POST http://localhost:3000/api/tickets \
  -H "Authorization: Bearer $USER_TOKEN" -H 'Content-Type: application/json' \
  -d '{"subject":"Double charged on my invoice","description":"I was billed twice for my March invoice and need a refund."}'
```

The response comes back immediately with `status: "open"` and a `triageMode` field (`inngest`, `inline` or `inline-fallback`). A moment later the pipeline runs: Gemini (or the fallback) classifies it as `category: "billing"`, `priority: "high"`, `requiredSkills: ["billing"]`, then the regex engine matches it to the moderator from step 2 and flips the ticket to `status: "assigned"`.

**4. Check the result:**

```bash
curl http://localhost:3000/api/tickets/<ticketId> -H "Authorization: Bearer $USER_TOKEN"
```

## API reference

### Auth
| Method | Path | Access | Description |
|---|---|---|---|
| POST | `/api/auth/register` | public | Create an account (`name`, `email`, `password`). First account ever created becomes `admin`. |
| POST | `/api/auth/login` | public | `{ email, password }` → `{ token, user }` |
| GET | `/api/auth/me` | authenticated | Returns the caller's profile |

### Users (RBAC administration)
| Method | Path | Access | Description |
|---|---|---|---|
| GET | `/api/users` | admin | List all accounts |
| PATCH | `/api/users/:id/role` | admin | Change a user's tier: `user`/`moderator`/`admin` |
| PUT | `/api/users/:id/skills` | admin | Set a moderator's skill list + max concurrent load |
| GET | `/api/users/moderators/all` | moderator+ | List moderator skill profiles and current load |

### Tickets
| Method | Path | Access | Description |
|---|---|---|---|
| POST | `/api/tickets` | authenticated | Create a ticket; fires the AI triage pipeline |
| GET | `/api/tickets` | authenticated | List tickets (scoped: own for `user`, assigned for `moderator`, all for `admin`) |
| GET | `/api/tickets/:id` | owner / moderator / admin | Fetch a single ticket (including comments) |
| POST | `/api/tickets/:id/comments` | owner / moderator / admin | `{ body }` — add a comment |
| PATCH | `/api/tickets/:id/status` | assignee / admin | `{ status: "in_progress"\|"resolved"\|"closed" }` — moderator load is adjusted only when a ticket enters or leaves an active state |
| PATCH | `/api/tickets/:id/reassign` | admin | `{ moderatorId }` — manual override |

### Inngest
| Method | Path | Description |
|---|---|---|
| * | `/api/inngest` | Discovery/invocation endpoint used by the Inngest Dev Server / Cloud |

## How the pieces fit together

1. `POST /api/tickets` inserts the ticket and immediately sends a `ticket/created` event via the Inngest client — the HTTP response doesn't wait on AI.
2. `triageAndAssign` (in `src/inngest/functions/triageTicket.js`) picks up the event and runs 5 discrete, retryable steps: mark triaging → classify with Gemini → persist triage → regex-match to a moderator → emit `ticket/triaged`. The first four live in `services/triagePipeline.js` behind a tiny `step.run` interface, so the exact same code runs inline when `TRIAGE_MODE=inline` or when Inngest is unreachable.
3. `notifyOnTriage` independently subscribes to `ticket/triaged` to demonstrate fan-out — add as many subscribers as you like without touching the triage function.
4. `aiTriage.js` calls Gemini in JSON mode (model from `GEMINI_MODEL`, default `gemini-flash-latest`), validates its output, and degrades to a deterministic whole-word keyword heuristic if the API key is missing or the call fails.
5. `moderatorAssignment.js` builds a per-moderator regex from their skill list and scores candidates by match count and current load, so the same skill set someone types in as a comma-separated list becomes the routing key.
6. `middleware/auth.js` + `config/roles.js` enforce the 3-tier RBAC on every route, including owner-or-role checks for ticket status updates.

## Configuration

| Variable | Purpose | Default |
|---|---|---|
| `PORT` | HTTP port | `3000` |
| `JWT_SECRET` / `JWT_EXPIRES_IN` | Token signing | insecure dev secret / `8h` |
| `GEMINI_API_KEY` | Enables Gemini triage | empty → heuristic |
| `GEMINI_MODEL` | Gemini model ID | `gemini-flash-latest` |
| `TRIAGE_MODE` | `inline` to skip Inngest entirely | empty → Inngest with inline fallback |
| `SEED_DEMO` | `1` loads demo data on boot | empty |
| `INNGEST_DEV`, `INNGEST_EVENT_KEY`, `INNGEST_SIGNING_KEY` | Inngest dev server / cloud | dev server |

## Tests

```bash
npm test
```

The tests cover RBAC tiers, AI triage with skill-based routing, the unassigned queue, removing a demoted moderator from routing, moderator load across `resolved → closed`, comment permissions, input validation, the demo seed, and whole-word heuristic matching.

## Notes for production hardening

- Replace `src/config/db.js` with a real database (Postgres/Prisma, Mongo, etc.) — every route/service only calls its exported methods, so this is a single-file swap.
- Set a strong, unique `JWT_SECRET` and a short `JWT_EXPIRES_IN` with refresh tokens if needed.
- Deploy the Inngest functions behind the Inngest Cloud (set `INNGEST_EVENT_KEY` / `INNGEST_SIGNING_KEY`) instead of the local dev server.
- Add rate limiting (e.g. `express-rate-limit`) and schema validation (e.g. `zod`) in front of the public auth routes; routes currently do basic type and length checks.
- Data is in-memory and resets on restart — that's by design for a zero-dependency demo.
