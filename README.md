# TornTreasury Backend (Node.js + Express)

Independent backend service for TornTreasury — Personal Torn City Financial Operating System.

## Architecture
- **Framework**: Node.js + Express
- **Database**: PostgreSQL with `pg` connection pool and SSL support
- **Authentication**: Strict personal access security enforced via `x-api-secret` header
- **Hosting**: Render (Web Service)

## Directory Structure
```
trontreasury-be/
├── .env                  # Local secret environment configuration (git ignored)
├── .env.example          # Environment variables template
├── .gitignore            # Git ignore rules
├── package.json          # Dependencies & scripts
├── server.js             # Express application entrypoint
└── src/
    ├── config/           # Database pool & environment loader
    ├── middlewares/      # Personal secret auth & global error handler
    ├── repositories/     # Parameterized PostgreSQL queries
    ├── services/         # Business logic, COGS accounting & Torn API ingest
    ├── controllers/      # HTTP request/response handlers
    ├── routes/           # REST API routes
    └── scripts/          # Database migrations & seed scripts
```

## API Endpoints

| Method | Endpoint | Auth Required | Description |
|---|---|---|---|
| `GET` | `/health` | No | Health check for Render & Uptime pingers |
| `POST` | `/api/sync` | Yes (`x-api-secret`) | Triggers full sync from Torn API |
| `GET` | `/api/wealth/overview` | Yes (`x-api-secret`) | Latest snapshot & asset allocation breakdown |
| `GET` | `/api/wealth/history` | Yes (`x-api-secret`) | Historical asset snapshots |
| `GET` | `/api/bank/active` | Yes (`x-api-secret`) | Active City Bank investment & live accrued profit |
| `GET` | `/api/muggings` | Yes (`x-api-secret`) | Casualties, total lost, total won, net P&L |
| `GET` | `/api/ledger` | Yes (`x-api-secret`) | Itemized COGS ledger & in-stock asset valuation |
| `GET` | `/api/vault` | Yes (`x-api-secret`) | Faction vault deposits, withdrawals & balance |
| `GET` | `/api/logs` | Yes (`x-api-secret`) | Historical financial activity stream |

## Environment Variables (`.env`)
```env
PORT=5000
DATABASE_URL=postgresql://USER:PASSWORD@HOST:PORT/DATABASE?sslmode=require
TORN_API_KEY=YOUR_TORN_FULL_ACCESS_KEY
APP_SECRET=YOUR_CHOSEN_PERSONAL_SECRET_PASSPHRASE
FRONTEND_URL=http://localhost:3000
NODE_ENV=development
```

## Running Locally
```bash
# Install dependencies
npm install

# Run database migrations
npm run migrate

# (Optional) Seed realistic sample data
npm run seed

# Start server
npm start
# or development mode
npm run dev
```

## Deploying to Render
1. Push `trontreasury-be` to a dedicated GitHub repository.
2. In Render, create a new **Web Service**.
3. Set:
   - **Environment**: Node
   - **Build Command**: `npm install && npm run migrate`
   - **Start Command**: `npm start`
4. Add the environment variables from `.env` in the Render dashboard.
5. Setup a cron on **cron-job.org** to call `POST https://your-backend.onrender.com/api/sync` with header `x-api-secret: YOUR_SECRET` every 30 minutes to prevent sleeping and keep data fresh!
