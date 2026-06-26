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

## Project Structure

- `src/app.ts` - Application entry point
- `src/routes/` - Express routing layer
- `src/controllers/` - Request handlers and logic
- `src/models/` - Sequelize database models
- `src/middleware/` - Custom Express middlewares (authentication, validation, etc.)
- `src/config/` - Database configurations
