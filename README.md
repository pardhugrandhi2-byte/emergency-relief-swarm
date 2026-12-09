# Relief Swarm

Relief Swarm is an autonomous emergency-response and supply-chain operations site. It coordinates weather risk, warehouses, vehicles, routes, relief requests, and situation reports for control rooms, volunteers, and the public.

## Run locally

```powershell
npm install
npm test
npm start
```

Open `http://localhost:8080`. No API key is required. Open-Meteo failures and a missing Gemini key fall back to seeded telemetry and deterministic responses.

Set `GEMINI_API_KEY` to enable Gemini alert wording, route explanations, translations, and situation reports.

## Swarm architecture

```mermaid
flowchart LR
    UI[Control Room UI] --> API[Express REST + SSE]
    API --> ORCH[Swarm Orchestrator]
    ORCH --> WEATHER[Weather Agent]
    ORCH --> SUPPLY[Supply Agent]
    ORCH --> ROUTE[Route Planner]
    ORCH --> FLEET[Fleet Agent]
    ORCH --> DISPATCH[Dispatcher]
    ORCH --> COMMANDER[Commander]
    WEATHER --> DB[(Firestore / InMemory)]
    SUPPLY --> DB
    FLEET --> DB
    DISPATCH --> DB
    COMMANDER --> DB
```

## APIs

| Method | Path | Purpose |
|---|---|---|
| GET | `/healthz` | Process health |
| GET | `/readyz` | Database and Gemini readiness |
| GET | `/api/state` | Complete world snapshot |
| GET | `/api/weather` | Refresh weather and hazards |
| GET/POST | `/api/requests` | List or create relief orders |
| GET | `/api/orders` | List orders |
| GET | `/api/orders/:id` | Order and timeline |
| GET | `/api/vehicles` | Fleet telemetry |
| GET | `/api/suppliers` | Warehouse inventory |
| GET | `/api/routes?from=&to=` | Safest and fastest route |
| POST | `/api/scenario` | NORMAL / HEAVY_RAIN / FLOOD |
| POST | `/api/controls` | Speed, pause, and language |
| POST | `/api/demo` | Start the 60-second demo |
| GET | `/api/report` | Situation report |
| GET | `/api/agent-log` | Persisted agent activity |
| GET | `/api/events` | Server-Sent Events stream |
| POST | `/api/admin/reset` | Guarded world reset |

Errors use `{ "error": { "code", "message", "requestId" } }`. POST request relief calls accept `Idempotency-Key`.
When inventory cannot cover a complete request, available stock is dispatched and the root order records `requestedQuantity` and `unfilledQuantity`; the order timeline and Orders view show the shortfall.

## Firestore schema

Collections: `nodes`, `edges`, `suppliers`, `vehicles`, `camps`, `orders`, `alerts`, `agent_log`, `reports`, and `meta/simulation`. Inventory reservation and consumption run in Firestore transactions. The local fallback is an in-memory repository; seed state is reconstructed on reset.

## Google services

- **Gemini:** alert wording, route explanations, dynamic situation reports, and language output.
- **Firestore:** state, inventory transactions, order timelines, logs, and reports.
- **Cloud Run:** container hosting with unauthenticated public access.
- **Cloud Logging:** JSON structured severity and request-ID logs.

## Deployment

```powershell
cp .env.example .env
gcloud auth login
gcloud config set project YOUR_PROJECT_ID
gcloud run deploy relief-swarm --source . --region us-central1 --allow-unauthenticated --set-env-vars GOOGLE_CLOUD_PROJECT=YOUR_PROJECT_ID,GEMINI_API_KEY=YOUR_KEY
```

The Docker image runs as a non-root user and exposes port 8080.

## Demo script

1. Start at `NORMAL` and submit a high-priority water order.
2. Watch the request become planned, dispatched, and in transit.
3. Switch to `FLOOD` or select **Run 60s demo**.
4. Observe closed roads, vehicle rerouting, and updated agent activity.
5. Open the Situation Report and use **Read aloud**.

## Security checklist

- Zod validation and request length limits
- Helmet strict CSP and security headers
- API and POST rate limits
- Secrets remain in environment variables
- Admin reset requires `ADMIN_API_KEY` and `X-Admin-Token`
- Gemini prompts treat user data as delimited input
- No PII or secrets are added to structured logs

## Testing report

Run `npm test`. The suite covers hazard scoring, routing, blocked roads, supplier splits, transactional reservations, priority ranking, rerouting, weather caching/fallback, Gemini fallback, validation, SSE, security headers, scenario switching, and full request flows. External Open-Meteo and Gemini calls are disabled or mocked by test setup.
