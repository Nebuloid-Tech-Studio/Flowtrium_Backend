# Flowtrium Backend

Flowtrium Backend — The core backend infrastructure powering workforce management, project operations, task workflows, approvals, and team collaboration with scalable APIs and secure architecture.

## Tech Stack

- **Runtime**: Node.js
- **Framework**: Express.js
- **Database ORM**: Sequelize / Sequelize-TypeScript
- **Database**: PostgreSQL
- **Language**: TypeScript
- **Authentication**: JWT & bcryptjs
- **Validation**: express-validator

## Getting Started

### Prerequisites

- Node.js (v18+)
- PostgreSQL

### Installation

1. Install dependencies:
   ```bash
   npm install
   ```

2. Configure environment variables. Copy `.env.example` to `.env` and fill in the values:
   ```bash
   cp .env.example .env
   ```

3. Run database migrations / seeders (if applicable).

### Running the Application

- **Development Mode** (with hot-reloading):
  ```bash
  npm run dev
  ```

- **Build**:
  ```bash
  npm run build
  ```

- **Production Mode**:
  ```bash
  npm run start
  ```

## Database schema at startup

`DB_SCHEMA_MODE` decides what the backend does with the schema when it starts. Development is `npm run dev`, or `NODE_ENV` set to `development` or `test`. Everything else is production, including a build started with no settings. Without `DB_SCHEMA_MODE`, development means `sync` and production means `validate`. In production `sync` and every unknown value stop the start.

- `sync`: Sequelize creates the schema from the models. To create a new, empty database from a build, start it once with `NODE_ENV=development`. For development and tests only: it also drops columns the models do not declare.
- `validate`: read-only. The backend starts only if everything its models use exists. Use this in production, where schema changes are reviewed SQL in `migrations/`.

`node dist/scripts/check-schema.js` uses the same read-only schema and canonical-role inspection as startup, and prints separate schema compatibility, database-role authorization and readiness verdicts. Exit 0 permits validating startup; exit 1 refuses it (including a superuser on canonical structure); exit 2 leaves readiness unverified because development synchronization would run, which this command never performs. It does not exercise bootstrap, jobs or external providers. Before the canonical structure exists, the approved compatibility phase may still validate as the existing administrator. Production should use a restricted database login: see [docs/DATABASE_ROLE_CUTOVER.md](docs/DATABASE_ROLE_CUTOVER.md).

## Project Structure

- `src/app.ts` - Application entry point
- `src/routes/` - Express routing layer
- `src/controllers/` - Request handlers and logic
- `src/models/` - Sequelize database models
- `src/middleware/` - Custom Express middlewares (authentication, validation, etc.)
- `src/config/` - Database configurations
