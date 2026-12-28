# Task Flow — Product Requirements Document

**Version:** 1.1  
**Status:** Draft (Aligned with DBML & API Spec v1.1)  
**Product:** Task Flow  
**Type:** Collaborative Task Management System  
**Architecture:** RESTful API / Modular Monolith

---

## 1. Product Overview

Task Flow is a collaborative task management application inspired by simplified Trello.

The application enables users to create and manage projects, invite team members, organize tasks, assign work, and track task progress with filtering, sorting, and pagination.

Access control is intentionally modeled across **two independent scopes**:

1. **Platform Role (`user_role`):** Determines platform-level privileges across the entire system.
   - `USER` — Standard account (default on registration). Can create projects and join projects via invitation.
   - `ADMIN` — Platform administrator. Manages platform user accounts. Does **not** automatically own or gain access to any user's project.
2. **Project Role (`project_role`):** Determined per project via `project_members`.
   - `OWNER` — Full management control over that specific project, its members, invitations, and tasks. A project may have multiple `OWNER`s.
   - `MEMBER` — Read-only access to the project and its member list; can view and update the status of only their own assigned tasks.

The primary objective is to build a secure, maintainable, and well-tested backend application following modern backend engineering practices.

---

## 2. Technology Stack

| Component                      | Technology                                          |
| ------------------------------ | --------------------------------------------------- |
| Language                       | TypeScript                                          |
| Runtime                        | Node.js 24.24.0                                     |
| Framework                      | Fastify                                             |
| Database                       | PostgreSQL                                          |
| Database hosting (development) | Docker                                              |
| ORM                            | Prisma                                              |
| Package manager                | pnpm v12.30.1                                       |
| Image storage                  | Cloudflare R2 (frontend upload; backend stores URL) |
| Email service                  | Resend                                              |
| Environment                    | WSL2                                                |


---

## 3. Roles and Permissions

### 3.1 Platform Role: `USER`

- Default role assigned to every registered user.
- Can manage their own profile and password.
- Can create projects (automatically becomes `OWNER` of each project they create).
- Can accept project invitations sent to their email address.
- Can participate in multiple projects with different project roles in each.

### 3.2 Platform Role: `ADMIN`

Platform-level administrator.

Responsibilities:

- View, search, and filter platform users.
- View individual user details.
- Promote or demote users between `ADMIN` and `USER`.
- Ban and unban users.
- Soft-delete user accounts.
- Revoke a user's email verification.
- Update permitted user profile details (`name`, `avatarUrl`).

Constraints:

- `ADMIN` has **no automatic access** to projects, memberships, invitations, or tasks unless they are explicitly a member of that project.
- An `ADMIN` cannot demote, ban, or delete themselves.
- The last active (non-banned, non-deleted) platform `ADMIN` cannot be demoted, banned, or deleted.
- Sensitive administrative actions must be recorded in `admin_audit_logs`.

### 3.3 Project Role: `OWNER`

Project-level administrator (scoped to a single project).

Responsibilities:

- Update and soft-delete the project.
- Invite users via email invitations, list invitations, and revoke pending invitations.
- View project members, promote `MEMBER` to `OWNER`, demote `OWNER` to `MEMBER`, and remove members.
- Create, read, update, and permanently delete any task in the project.
- Assign or unassign tasks to any active member of the project.

Constraints:

- During normal project membership operations, an active project must always retain at least one `OWNER`.

### 3.4 Project Role: `MEMBER`

Project collaborator (scoped to a single project).

Responsibilities:

- View project details and project member list in read-only mode.
- View only tasks assigned to them.
- Update only the `status` of their own assigned tasks.

Constraints:

- Cannot invite or manage members.
- Cannot update or delete the project.
- Cannot create, delete, or view other members' tasks.
- Cannot modify task title, description, priority, due date, or assignee.

---

## 4. Functional Requirements

### 4.1 Authentication and Account Management

**User Registration**

- Users register using `name`, `email`, and `password`.
- Emails are normalized to lowercase.
- Active (non-deleted) email addresses must be unique (`WHERE deleted_at IS NULL`). Soft-deleted accounts do not permanently lock an email address from future re-registration.
- Passwords must be securely hashed before storage.
- New accounts start with `role = USER`, `is_verified = false`, `is_banned = false`, and `token_version = 0`.

**Email Verification**

- A cryptographically random **opaque token** (not a JWT) is generated; only its SHA-256 hash is stored in `auth_tokens` (`type = EMAIL_VERIFICATION`).
- Verification tokens expire after **24 hours** and are single-use (`consumed_at`).
- Issuing a new verification email revokes any prior unconsumed verification tokens (`revoked_at`) for that user.
- Emails are dispatched through Resend with a **target delivery time of 15–20 seconds** (best-effort; depends on email provider latency).
- Users must verify their email before logging in.
- Resend verification endpoints must be rate-limited and return generic responses to prevent account enumeration.

**User Login**

- Users authenticate with email and password.
- Successful login returns a signed **JWT access token** (15-minute lifetime, `expiresIn: 900`).
- Invalid credentials, unverified accounts, banned accounts, and soft-deleted accounts must be rejected.
- Every authenticated request validates the JWT signature, expiration, and verifies against the database that the user exists, is not soft-deleted, is verified, is not banned, and that `token_version` matches the token claim.
  - **Tradeoff:** This adds one indexed PK lookup (~1–2 ms) per request in exchange for immediate revocation on logout, password reset/change, ban, role change, verification revocation, and deletion.
- Refresh tokens are deferred to post-MVP; users re-authenticate when the 15-minute access token expires.

**Logout**

- Increments `users.token_version`, invalidating all active sessions belonging to the user.

**Forgot Password & Password Reset**

- Unauthenticated users can request a password reset link by email (rate-limited, generic response).
- Generates a cryptographically random **opaque token** stored as a SHA-256 hash in `auth_tokens` (`type = PASSWORD_RESET`).
- Reset token expires after **30 minutes** and is single-use.
- Issuing a new reset token revokes any prior unconsumed reset tokens for that user.
- Emails are dispatched through Resend with a **target delivery time of 15–20 seconds**.
- Resetting requires the valid token, `newPassword`, and matching `confirmPassword`.
- Successful reset updates the password hash, marks the token consumed, and increments `token_version` to invalidate existing sessions.

**Profile Management**
Authenticated users can:

- View their own profile (`name`, `email`, `role`, `isVerified`, `avatarUrl`).
- Update `name` and/or `avatarUrl` (avatar files are uploaded via the frontend to Cloudflare R2; backend validates and stores the resulting URL).
- Change their password by providing `currentPassword`, `newPassword`, and `confirmPassword`. Current password must be verified, new password must differ from current password, and `token_version` is incremented to invalidate existing sessions (requiring re-login).
- Users cannot modify protected fields such as `role`, `isVerified`, `isBanned`, or `deletedAt`.

### 4.2 Project Management

- Any authenticated, verified, active user can create a project and is automatically added as its `OWNER` in `project_members` inside the same database transaction.
- Project list (`GET /projects`) returns paginated summaries of projects the user belongs to (metadata and role, **not** embedded task lists to avoid unbounded payloads).
- Project detail (`GET /projects/:projectId`) returns full project details (tasks are fetched via the dedicated tasks endpoint).
- Only `OWNER`s can update or soft-delete (`deleted_at`) a project.
- Soft-deleted projects retain all related rows (members, tasks, invitations) for history and are inaccessible via normal project endpoints.
- Non-members (and requests for non-existent or soft-deleted projects) receive `404 Not Found` to avoid leaking resource existence.

### 4.3 Project Membership & Invitations

- Only `OWNER`s can invite users via email, list invitations, and revoke pending invitations.
- Invitations use a cryptographically random **opaque token** stored as a SHA-256 hash in `project_invitations` and expire after **24 hours**.
- Invitation emails are normalized to lowercase and dispatched via Resend (target 15–20 seconds).
- At most one `PENDING` invitation may exist per `(project_id, email)` (enforced via PostgreSQL partial unique index). Re-inviting an email whose previous pending invitation has expired revokes the old row and creates a new one in a transaction.
- Accepting an invitation requires an authenticated, verified user whose email matches the invited email exactly. Unregistered invitees must register and verify their email before accepting (within the 24-hour window).
- Accepting adds the user to `project_members` with role `MEMBER` and marks the invitation `ACCEPTED` inside a transaction.
- `OWNER`s can promote a `MEMBER` to `OWNER`, demote an `OWNER` to `MEMBER`, or remove any member — except they cannot demote or remove the **last remaining `OWNER`** of an active project.
- **Member removal policy:** When an `OWNER` removes a member from a project, all tasks assigned to that member in that project are atomically unassigned (`assigned_to = NULL`), and the `project_members` row is then deleted in the same database transaction. Task history is preserved.

### 4.4 Task Management

- Only `OWNER`s can create, update, permanently delete, and assign/unassign tasks.
- Task fields: `title`, `description` (optional), `status` (`TODO` | `IN_PROGRESS` | `COMPLETED`), `priority` (`LOW` | `MEDIUM` | `HIGH`), `dueDate` (optional ISO-8601 UTC timestamp), `createdBy` (immutable), `assignedTo` (optional; nullable).
- **Same-project assignment invariant:** A non-null `assignedTo` must be an active member of the same project. Enforced both in application logic and at the database level via composite FK `tasks.(project_id, assigned_to) -> project_members.(project_id, user_id)`.
- Tasks can be explicitly unassigned by setting `assignedTo` to `null`.
- On task creation (or when changing `dueDate`), `dueDate` must not be in the past. Existing overdue tasks may still have other fields updated without changing `dueDate`.
- Any status transition between `TODO`, `IN_PROGRESS`, and `COMPLETED` is allowed in MVP (including reopening completed tasks).
- `MEMBER`s can only view tasks assigned to them and can only update the `status` field of their assigned tasks via the dedicated status endpoint.
- If a `MEMBER` requests another member's task by ID inside a project they belong to, the API returns `404 Not Found` to avoid leaking other members' task existence.

### 4.5 Task Filtering, Sorting, and Pagination

The task listing endpoint (`GET /projects/:projectId/tasks`) must support:

- **Filtering:**
  - `status` (`TODO` | `IN_PROGRESS` | `COMPLETED`)
  - `priority` (`LOW` | `MEDIUM` | `HIGH`)
- **Sorting:**
  - `sortBy` (`dueDate` | `priority`, default `dueDate`)
  - `order` (`asc` | `desc`, default `asc`)
  - Note: PostgreSQL orders `task_priority` enum by declaration order (`LOW` < `MEDIUM` < `HIGH`).
- **Pagination (offset-based for MVP):**
  - `page` (default `1`, min `1`)
  - `limit` (default `10`, min `1`, max `100`)
  - Paginated responses include standardized metadata (`page`, `limit`, `totalItems`, `totalPages`, `hasNextPage`, `hasPrevPage`).

Offset pagination is also supported on `GET /projects`, `GET /projects/:projectId/invitations`, and `GET /admin/users`.

### 4.6 Platform User Management (`ADMIN`)

`ADMIN` users can:

- List platform users with search (`name` or `email`), filtering (`role`, `isVerified`, `isBanned`), and pagination.
- View user details by ID.
- Promote/demote users between `USER` and `ADMIN` (increments `token_version`).
- Ban/unban users:
  - **Ban** sets `is_banned = true` and increments `token_version`. Memberships and task assignments are **preserved** because banning is reversible. If the banned user is the sole `OWNER` of any active project, the action still succeeds for platform security, those affected project IDs are recorded in `admin_audit_logs.metadata`, and those projects are temporarily ownerless until unbanned or reassigned.
  - **Unban** sets `is_banned = false`.
- Soft-delete users:
  - Sets `deleted_at = now()`, increments `token_version`, revokes all active `auth_tokens` (`revoked_at = now()`), and unassigns all **open** (`TODO`, `IN_PROGRESS`) tasks assigned to them.
  - Preserves `COMPLETED` task attribution, `created_by`, `invited_by`, `project_members`, and `admin_audit_logs` for historical integrity.
  - If the deleted user was the sole `OWNER` of any active project, affected project IDs are recorded in `admin_audit_logs.metadata`.
- Revoke email verification: sets `is_verified = false`, increments `token_version`, and sets `revoked_at = now()` on outstanding `EMAIL_VERIFICATION` / `PASSWORD_RESET` tokens.
- Update permitted details (`name`, `avatarUrl`) — never passwords.

Self-action (`adminId === targetUserId`) and actions targeting the last active `ADMIN` are rejected for role change, ban, and delete.

---

## 5. Database Requirements

PostgreSQL managed through Prisma migrations:

Core tables:

- `users`
- `projects`
- `project_members` (composite PK `(project_id, user_id)`)
- `tasks`
- `project_invitations`
- `auth_tokens`
- `admin_audit_logs`

Requirements:

- Primary keys, foreign keys, and composite FK for same-project task assignment.
- Explicit `ON DELETE` rules on every relationship (`RESTRICT` for business/audit data, `CASCADE` only for ephemeral `auth_tokens`, `SET NULL` only for nullable `admin_audit_logs.target_user_id`).
- PostgreSQL partial unique indexes for active user emails (`WHERE deleted_at IS NULL`) and pending invitations (`WHERE status = 'PENDING'`).
- Targeted composite indexes aligned with query patterns.
- Timestamps stored as `timestamptz` (UTC).
- Detailed design lives in `docs/entity-relationship.dbml` (and should be paired with `docs/database-design.md` and an exported ER diagram image).

---

## 6. Security Requirements

- Passwords hashed with a strong slow hashing algorithm (never stored or returned in plaintext).
- Opaque cryptographically random tokens (SHA-256 hashed at rest) for email verification, password reset, and project invitations.
- Signed JWT access tokens with `token_version` checked on every authenticated request.
- Strict separation of authentication (identity) and authorization (platform role, project membership, project role, task assignee ownership).
- Anti-enumeration: generic responses for `forgot-password` and `resend-verification`; `404 Not Found` for non-members on project-scoped routes and for members requesting another member's task by ID.
- Rate limiting on sensitive authentication endpoints (login, register, resend verification, forgot password).
- Sensitive credentials, raw tokens, and passwords must never be logged.
- Emails normalized to lowercase before validation, lookup, and storage.
- Input validation on every request body, path param, and query param.
- Reject mass-assignment attempts (protected fields ignored/rejected by strict schemas).

---

## 7. API Design

API endpoint design, HTTP methods, request/response contracts, pagination envelope, error codes, and authorization matrix are defined in [api-specification.md](file:///home/aniket/development/projects/taskflow-api/docs/api-specification.md).

---

## 8. Out of Scope for Initial MVP

The following features are intentionally deferred beyond MVP (some were part of the initial brainstorming roadmap and will be revisited in v2):

- Subtasks and labels (deferred from initial roadmap to keep MVP focused).
- Refresh tokens and per-device session revocation.
- Viewing/exporting `admin_audit_logs` via an HTTP endpoint (writing audit logs _is_ in MVP).
- Real-time collaboration and WebSocket notifications.
- Task comments and activity feeds.
- Backend file upload handling / attachments (avatar URLs are supplied by the frontend).
- Recurring tasks and advanced analytics.
- Full-text task search and cursor-based pagination (post-MVP optimization).

---

## 9. MVP Completion Criteria

The MVP is complete when:

1. Users can register, verify their email (opaque token), log in, log out, reset password, and manage their profile.
2. Users can create projects and become `OWNER`s automatically.
3. `OWNER`s can invite members (opaque token), manage roles, and remove members (atomic task unassignment).
4. `OWNER`s can fully manage tasks and enforce same-project assignment.
5. `MEMBER`s can view their assigned tasks and update only their status.
6. Filtering, sorting, and pagination work reliably with standardized metadata.
7. `ADMIN`s can manage platform users safely with audit logging and self/last-admin guards.
8. Authentication, authorization, anti-enumeration (`404` vs `403`), and DB integrity constraints are covered by automated tests.
9. API documentation (Swagger/OpenAPI) is generated and kept in sync.
10. The backend is deployed and documented.
