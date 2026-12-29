# Task Flow API

Backend REST API for **Task Flow**, a collaborative task management system inspired by simplified Trello.

> **Status:** Phase 1 (Project Setup & Architecture) complete | Next: Phase 2 (PostgreSQL & Prisma).

---

## Overview

Task Flow allows users to create projects, invite collaborators by email, manage tasks, and track progress with filtering, sorting, and pagination. It is designed as a **Modular Monolith** REST API with strong relational integrity, clear authorization boundaries, and production-minded security defaults.

### Planned MVP Features

- **Authentication & Accounts:** Registration, email verification, login, logout, forgot/reset password, profile management, and password change.
- **Projects & Collaboration:** Project CRUD, soft deletion, email invitations, membership management, and multiple project owners.
- **Task Management:** Task CRUD, priorities, statuses, due dates, same-project assignment, filtering, sorting, and offset pagination.
- **Platform Administration:** User search/filtering, role management, ban/unban, soft deletion, verification revocation, and append-only audit logs.

---

## Access Control Model

Permissions are separated across **two independent scopes**:

| Scope                    | Roles             | Purpose                                                                                                   |
| ------------------------ | ----------------- | --------------------------------------------------------------------------------------------------------- |
| Platform (`user_role`)   | `USER`, `ADMIN`   | Global account privileges. `ADMIN` manages platform users and has no implicit access to any project.      |
| Project (`project_role`) | `OWNER`, `MEMBER` | Scoped per project via `project_members`. Any verified user can create a project and becomes its `OWNER`. |

---

## Tech Stack

| Layer           | Choice                                              |
| --------------- | --------------------------------------------------- |
| Language        | TypeScript                                          |
| Runtime         | Node.js `24.24.0`                                   |
| Framework       | Fastify                                             |
| Database        | PostgreSQL (Docker for local development)           |
| ORM             | Prisma                                              |
| Package Manager | pnpm `12.31.0`                                      |
| Email Service   | Resend                                              |
| Object Storage  | Cloudflare R2 (frontend upload; backend stores URL) |
| Dev Environment | WSL2                                                |

---

## Key Architecture & Security Decisions

- **Same-project assignment at the DB layer:** Composite foreign key `tasks.(project_id, assigned_to) -> project_members.(project_id, user_id)` with `ON DELETE RESTRICT` prevents assigning tasks to non-members and requires explicit transactional unassignment when removing a member.
- **Dual token strategy:** Short-lived signed JWT access tokens (15 min) paired with a DB-checked `token_version` for immediate session revocation. Email verification, password reset, and invitation links use cryptographically random opaque tokens stored only as SHA-256 hashes.
- **Soft-delete safe uniqueness:** PostgreSQL partial unique indexes enforce unique active emails (`WHERE deleted_at IS NULL`) and a single pending invitation per `(project_id, email)` (`WHERE status = 'PENDING'`).
- **Anti-enumeration:** Non-members receive `404 Not Found` (not `403`) on project-scoped endpoints, members receive `404` for other members' tasks, and password-reset/verification-resend return generic responses.
- **Safe identifiers & pagination:** PostgreSQL `BIGINT` IDs serialized as strings in JSON, with standardized offset pagination metadata across list endpoints.

---

## Documentation

| Document                                               | Description                                                                    |
| ------------------------------------------------------ | ------------------------------------------------------------------------------ |
| [Product Requirements](./docs/product-requirements.md) | Scope, roles, functional rules, security requirements, and MVP criteria        |
| [API Specification](./docs/api-specification.md)       | REST conventions, endpoints, contracts, status codes, and authorization matrix |
| [ER Diagram (DBML)](./docs/entity-relationship.dbml)   | Source schema, indexes, delete rules, and PostgreSQL constraints               |
| [ER Diagram (PNG)](./docs/entity-relationship.png)     | Visual database schema                                                         |
| [ER Diagram (SVG)](./docs/entity-relationship.svg)     | Scalable vector database schema                                                |

---

## Entity Relationship Diagram

![Task Flow ER Diagram](./docs/entity-relationship.png)

---

## Current Repository Structure

```text
taskflow-api/
├── .vscode/
│   └── settings.json
├── docs/
│   ├── api-specification.md
│   ├── entity-relationship.dbml
│   ├── entity-relationship.png
│   ├── entity-relationship.svg
│   └── product-requirements.md
├── src/
│   ├── config/
│   │   └── env.ts
│   ├── plugins/
│   │   └── error-handler.ts
│   ├── shared/
│   │   ├── errors/
│   │   │   ├── app-error.ts
│   │   │   ├── http-errors.ts
│   │   │   └── index.ts
│   │   └── http/
│   │       └── api-response.ts
│   ├── app.ts
│   └── server.ts
├── .editorconfig
├── .env.example
├── .gitattributes
├── .gitignore
├── .prettierignore
├── .prettierrc
├── eslint.config.js
├── package.json
├── pnpm-lock.yaml
├── pnpm-workspace.yaml
├── README.md
└── tsconfig.json
```

---

## Development Roadmap

| Phase   | Focus                                                               | Status    |
| ------- | ------------------------------------------------------------------- | --------- |
| Phase 0 | Requirements, DB modeling, ER diagram, API specification            | Completed |
| Phase 1 | Project setup, Fastify + TypeScript architecture, error handling    | Completed |
| Phase 2 | PostgreSQL, Prisma schema, SQL migrations, partial indexes, seeding | Pending   |
| Phase 3 | Authentication, opaque email tokens, JWT + `token_version`, profile | Pending   |
| Phase 4 | Projects, membership management, email invitations                  | Pending   |
| Phase 5 | Task management, assignments, status workflow                       | Pending   |
| Phase 6 | Filtering, sorting, offset pagination, query optimization           | Pending   |
| Phase 7 | Authorization hardening, security checks, rate limiting, audit logs | Pending   |
| Phase 8 | Unit/integration/auth tests and OpenAPI/Swagger documentation       | Pending   |
| Phase 9 | Deployment, production config, logging, health checks               | Pending   |

---

## Deliberately Out of Scope (MVP)

To keep the initial release focused and shippable, the following are deferred beyond v1:

- Subtasks and labels
- Refresh tokens and per-device session revocation
- HTTP endpoints for reading or exporting `admin_audit_logs` (writing is included in MVP)
- Real-time collaboration and WebSocket notifications
- Task comments, activity feeds, and file attachments
- Full-text search and cursor-based pagination

---

## Getting Started

### Prerequisites

- Node.js `24.24.0`
- pnpm `12.31.0`

### Local Setup

1. Install dependencies:

```bash
pnpm install
```

2. Create your local environment file from the template:

```bash
cp .env.example .env
```

3. Update `.env` with a strong `JWT_SECRET` (minimum 32 characters) and your `DATABASE_URL` (PostgreSQL via Docker will be added in **Phase 2**).

4. Start the development server:

```bash
pnpm dev
```

Verify the server is running:

- `GET /` (smoke check)
- `GET /health` (returns `{ "status": "ok" }`)

### Available Scripts

| Command | Description |
| --- | --- |
| `pnpm dev` | Run the server in watch mode with `tsx` |
| `pnpm build` | Compile TypeScript to `dist/` |
| `pnpm start` | Run the compiled server (`node dist/server.js`) |
| `pnpm typecheck` | Run TypeScript type checking without emitting files |
| `pnpm lint` | Run ESLint across the repository |
| `pnpm lint:fix` | Auto-fix ESLint issues |
| `pnpm format` | Format code with Prettier |
| `pnpm format:check` | Verify Prettier formatting |
