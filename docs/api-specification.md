# Task Flow — API Specification

**Version:** 1.1
**Status:** Draft (Aligned with PRD v1.1 & DBML)
**API Style:** REST
**Base URL:** `/api/v1`

---

# 1. General API Conventions

## 1.1 Base URL

All endpoints are prefixed with `/api/v1`.

## 1.2 Authentication

Protected endpoints require a signed JWT access token in the `Authorization` header:

```http
Authorization: Bearer <access_token>
```

On every authenticated request, the backend verifies the JWT signature and expiration **and** checks PostgreSQL to confirm:
- User exists and `deleted_at IS NULL`
- `is_verified === true`
- `is_banned === false`
- `token_version` matches the `ver` (token version) claim inside the JWT

If any check fails, return `401 Unauthorized`.

## 1.3 Content Type & Naming Convention

- Request and response bodies use `application/json` (except `204 No Content` responses).
- JSON fields use **camelCase** (`dueDate`, `isVerified`, `assignedTo`, `createdAt`).
- Database columns use **snake_case** (mapped via Prisma `@map` / `@@map`).
- All email inputs are trimmed and normalized to **lowercase** before lookup, validation, or storage.
- All timestamps use **ISO-8601 UTC strings** (e.g., `"2027-01-15T18:00:00.000Z"`).

## 1.4 Standard Response Structures

**Single-resource success:**

```json
{
  "success": true,
  "message": "Project created successfully",
  "data": {
    "id": "101",
    "title": "Task Flow"
  }
}
```

**Paginated list success:**

```json
{
  "success": true,
  "message": "Tasks retrieved successfully",
  "data": [
    {
      "id": "501",
      "title": "Implement authentication"
    }
  ],
  "meta": {
    "page": 1,
    "limit": 10,
    "total": 42,
    "totalPages": 5
  }
}
```

Default pagination parameters on all list endpoints:
- `page`: integer, default `1`, minimum `1`
- `limit`: integer, default `10`, minimum `1`, maximum `100`

**Error response:**

```json
{
  "success": false,
  "error": {
    "code": "VALIDATION_ERROR",
    "message": "Validation failed",
    "details": [
      {
        "field": "email",
        "message": "Invalid email address"
      }
    ]
  }
}
```

(`details` is included for field-level validation failures and omitted when not applicable.)

## 1.5 HTTP Status Codes

| Status | Error Code | Meaning | Typical Usage |
| --- | --- | --- | --- |
| 200 | - | OK | Successful read or update |
| 201 | - | Created | Resource created |
| 204 | - | No Content | Successful delete or revoke with no body |
| 400 | `BAD_REQUEST` | Bad Request | Malformed JSON or invalid path param |
| 401 | `UNAUTHORIZED` | Unauthorized | Missing/invalid/expired JWT, stale `token_version`, invalid credentials, banned/unverified/deleted on login |
| 403 | `FORBIDDEN` | Forbidden | Authenticated project `MEMBER` attempting an `OWNER`-only action, or non-`ADMIN` accessing `/admin/*` |
| 404 | `NOT_FOUND` | Not Found | Resource does not exist, is soft-deleted, user is **not a member** of the project, or a `MEMBER` requests another member's task by ID |
| 409 | `CONFLICT` | Conflict | Duplicate active email, duplicate pending invitation, last-`OWNER`/last-`ADMIN`/self-action violation, already a project member |
| 422 | `VALIDATION_ERROR` | Unprocessable Entity | Schema/field validation failure or business rule violation (e.g., assignee is not a project member, `dueDate` in the past on creation, expired/consumed/revoked token, password mismatch) |
| 429 | `RATE_LIMIT_EXCEEDED` | Too Many Requests | Rate limit exceeded (includes `Retry-After` header when available) |
| 500 | `INTERNAL_ERROR` | Internal Server Error | Unexpected unhandled failure (never leaks stack traces or SQL details) |
| 503 | `SERVICE_UNAVAILABLE` | Service Unavailable | Downstream dependency or service temporarily unavailable |

> **Anti-Enumeration Rule (`404` vs `403`):**
> - Any `/projects/:projectId/*` request by an authenticated user who is **not a member** of that project returns **`404 Not Found`** (indistinguishable from a non-existent or soft-deleted project).
> - Any `/projects/:projectId/tasks/:taskId` request by a project `MEMBER` for a task **not assigned to them** returns **`404 Not Found`**.
> - Only when a user *is* confirmed to belong to the project (or hits the global `/admin/*` namespace) does insufficient role return **`403 Forbidden`**.

## 1.6 Resource Identifiers

Database primary keys use PostgreSQL `BIGINT`. All IDs are serialized as **strings** in API requests/responses to avoid JavaScript `Number.MAX_SAFE_INTEGER` precision loss.

```json
{
  "id": "922337203685477580"
}
```

---

# 2. Authentication and Account Management

Base path: `/api/v1/auth`

## 2.1 Register User

**POST** `/auth/register`

- Authentication: Not required (rate-limited).
- Request body:

```json
{
  "name": "Aniket",
  "email": "aniket@example.com",
  "password": "StrongPassword123"
}
```

- Behavior:
  - Validate required fields and normalize `email` to lowercase.
  - Ensure no active (`deleted_at IS NULL`) user holds this email.
  - Hash password securely.
  - Create user with `role = USER`, `is_verified = false`, `is_banned = false`, `token_version = 0`.
  - Generate a cryptographically random **opaque token** (not a JWT), store its SHA-256 hash in `auth_tokens` (`type = EMAIL_VERIFICATION`, `expires_at = now() + 24h`).
  - Dispatch verification email via Resend (target delivery: 15–20 seconds).
- Responses:
  - `201 Created`:

```json
{
  "success": true,
  "message": "Registration successful. Please verify your email.",
  "data": {
    "id": "101",
    "name": "Aniket",
    "email": "aniket@example.com",
    "role": "USER",
    "isVerified": false
  }
}
```

  - `400 Bad Request` — validation error
  - `409 Conflict` — active account with email already exists
  - `429 Too Many Requests` — rate limit exceeded

## 2.2 Verify Email

**POST** `/auth/verify-email`

- Authentication: Not required.
- Request body:

```json
{
  "token": "<opaque_verification_token>"
}
```

- Behavior:
  - Hash submitted token with SHA-256 and look up in `auth_tokens` where `type = EMAIL_VERIFICATION`.
  - Verify token exists, `consumed_at IS NULL`, `revoked_at IS NULL`, and `expires_at > now()`.
  - Verify linked user exists and `deleted_at IS NULL`.
  - Inside a transaction: set `users.is_verified = true` and `auth_tokens.consumed_at = now()`.
- Responses:
  - `200 OK`
  - `400 Bad Request` — missing/malformed token
  - `422 Unprocessable Entity` — invalid, expired, consumed, or revoked token

## 2.3 Resend Verification Email

**POST** `/auth/resend-verification`

- Authentication: Not required (rate-limited).
- Request body:

```json
{
  "email": "aniket@example.com"
}
```

- Behavior:
  - Always return the same generic `200 OK` message to prevent account enumeration.
  - If an active, unverified user exists: revoke prior unconsumed `EMAIL_VERIFICATION` tokens (`revoked_at = now()`), create a new opaque token (24h expiry), and dispatch email via Resend (target: 15–20 seconds).
- Responses:
  - `200 OK` (generic message)
  - `400 Bad Request` — invalid email format
  - `429 Too Many Requests` — rate limit exceeded

## 2.4 Login

**POST** `/auth/login`

- Authentication: Not required (rate-limited).
- Request body:

```json
{
  "email": "aniket@example.com",
  "password": "StrongPassword123"
}
```

- Behavior:
  - Find active (`deleted_at IS NULL`) user by lowercase email.
  - Verify password hash.
  - Reject unverified (`is_verified = false`) or banned (`is_banned = true`) accounts.
  - Issue a signed JWT access token (`expiresIn: 900` seconds = 15 minutes) containing user ID (`sub`), platform `role`, and `token_version` (`ver`).
- Responses:
  - `200 OK`:

```json
{
  "success": true,
  "message": "Login successful",
  "data": {
    "accessToken": "<jwt_token>",
    "tokenType": "Bearer",
    "expiresIn": 900,
    "user": {
      "id": "101",
      "name": "Aniket",
      "email": "aniket@example.com",
      "role": "USER",
      "isVerified": true,
      "avatarUrl": null
    }
  }
}
```

  - `400 Bad Request` — validation error
  - `401 Unauthorized` — invalid credentials, unverified, or banned account
  - `429 Too Many Requests` — rate limit exceeded

> **MVP Tradeoff:** Refresh tokens are deferred to post-MVP. Users re-authenticate when the 15-minute access token expires.

## 2.5 Logout

**POST** `/auth/logout`

- Authentication: Required.
- Behavior:
  - Increment `users.token_version` to invalidate all active JWT access tokens belonging to the user.
- Responses:
  - `200 OK`
  - `401 Unauthorized`

## 2.6 Forgot Password

**POST** `/auth/forgot-password`

- Authentication: Not required (rate-limited).
- Request body:

```json
{
  "email": "aniket@example.com"
}
```

- Behavior:
  - Always return the same generic `200 OK` message to prevent account enumeration.
  - If an active user exists: revoke prior unconsumed `PASSWORD_RESET` tokens (`revoked_at = now()`), create a new cryptographically random opaque token (SHA-256 hashed, `expires_at = now() + 30m`), and dispatch email via Resend (target: 15–20 seconds).
- Responses:
  - `200 OK` (generic message)
  - `400 Bad Request` — invalid email format
  - `429 Too Many Requests` — rate limit exceeded

## 2.7 Reset Password

**POST** `/auth/reset-password`

- Authentication: Not required.
- Request body:

```json
{
  "token": "<opaque_password_reset_token>",
  "newPassword": "NewStrongPassword123",
  "confirmPassword": "NewStrongPassword123"
}
```

- Behavior:
  - Confirm `newPassword === confirmPassword` and meets password policy.
  - Hash token with SHA-256 and look up in `auth_tokens` where `type = PASSWORD_RESET`.
  - Verify token exists, `consumed_at IS NULL`, `revoked_at IS NULL`, and `expires_at > now()`.
  - Verify linked user exists and `deleted_at IS NULL`.
  - Inside a transaction: update password hash, mark `auth_tokens.consumed_at = now()`, and increment `users.token_version`.
- Responses:
  - `200 OK`
  - `400 Bad Request` — validation error
  - `422 Unprocessable Entity` — password mismatch or invalid/expired/consumed/revoked token

## 2.8 Change Password

**PATCH** `/auth/change-password`

- Authentication: Required.
- Request body:

```json
{
  "currentPassword": "OldPassword123",
  "newPassword": "NewPassword123",
  "confirmPassword": "NewPassword123"
}
```

- Behavior:
  - Verify `currentPassword` against stored hash.
  - Verify `newPassword === confirmPassword`, meets password policy, and differs from `currentPassword`.
  - Update password hash and increment `users.token_version` (invalidates all existing sessions; user must log in again).
- Responses:
  - `200 OK`
  - `400 Bad Request` — validation error
  - `401 Unauthorized` — missing/invalid JWT or incorrect `currentPassword`
  - `422 Unprocessable Entity` — password mismatch or `newPassword` equals `currentPassword`

## 2.9 Get Current User

**GET** `/auth/me`

- Authentication: Required.
- Responses:
  - `200 OK`:

```json
{
  "success": true,
  "message": "Profile retrieved successfully",
  "data": {
    "id": "101",
    "name": "Aniket",
    "email": "aniket@example.com",
    "role": "USER",
    "isVerified": true,
    "avatarUrl": null,
    "createdAt": "2026-12-28T10:00:00.000Z"
  }
}
```

  - `401 Unauthorized`

## 2.10 Update Current User Profile

**PATCH** `/auth/me`

- Authentication: Required.
- Request body (at least one field required; unknown/protected fields rejected):

```json
{
  "name": "Aniket Kumar",
  "avatarUrl": "https://cdn.example.com/avatar.png"
}
```

- Behavior:
  - Update only provided allowed fields (`name`, `avatarUrl`). `avatarUrl` may be `null` to clear it.
  - Reject protected fields (`role`, `isVerified`, `isBanned`, `deletedAt`, `tokenVersion`, `email`, `password`).
- Responses:
  - `200 OK` (updated profile object)
  - `400 Bad Request` — validation error or disallowed fields
  - `401 Unauthorized`

---

# 3. Project Management

Base path: `/api/v1/projects`

Access rules:
- Any authenticated, verified, active user (`USER` or `ADMIN`) can create a project and automatically becomes its `OWNER`.
- Non-members (or requests targeting soft-deleted/non-existent projects) receive `404 Not Found`.
- `ADMIN` receives **no** automatic access to projects they are not a member of.
- A project can have multiple `OWNER`s.

## 3.1 Create Project

**POST** `/projects`

- Authentication: Required (any verified active user).
- Request body:

```json
{
  "title": "Task Flow",
  "description": "Collaborative task management application"
}
```

- Behavior:
  - Inside a transaction: create the project and add the requesting user to `project_members` with `role = OWNER`.
- Responses:
  - `201 Created`:

```json
{
  "success": true,
  "message": "Project created successfully",
  "data": {
    "id": "201",
    "title": "Task Flow",
    "description": "Collaborative task management application",
    "myRole": "OWNER",
    "createdAt": "2026-12-28T10:05:00.000Z",
    "updatedAt": "2026-12-28T10:05:00.000Z"
  }
}
```

  - `400 Bad Request`
  - `401 Unauthorized`

## 3.2 Get All Projects

**GET** `/projects`

- Authentication: Required.
- Description: Retrieve paginated summaries of active (`deleted_at IS NULL`) projects where the authenticated user is a member. **Does not embed task arrays** (use `GET /projects/:projectId/tasks` to fetch tasks).
- Query parameters:

| Parameter | Type | Default | Constraints |
| --- | --- | --- | --- |
| `page` | integer | `1` | min `1` |
| `limit` | integer | `10` | min `1`, max `100` |
| `role` | enum | — | optional filter: `OWNER` / `MEMBER` |

- Responses:
  - `200 OK` (paginated list with `meta`):

```json
{
  "success": true,
  "message": "Projects retrieved successfully",
  "data": [
    {
      "id": "201",
      "title": "Task Flow",
      "description": "Collaborative task management application",
      "myRole": "OWNER",
      "memberCount": 4,
      "createdAt": "2026-12-28T10:05:00.000Z",
      "updatedAt": "2026-12-28T10:05:00.000Z"
    }
  ],
  "meta": {
    "page": 1,
    "limit": 10,
    "total": 1,
    "totalPages": 1
  }
}
```

  - `400 Bad Request` — invalid query params
  - `401 Unauthorized`

## 3.3 Get Project By ID

**GET** `/projects/:projectId`

- Authentication: Required (project `OWNER` or `MEMBER`).
- Description: Retrieve project details and caller's role. Tasks are retrieved separately via `GET /projects/:projectId/tasks`.
- Responses:
  - `200 OK` (project detail object including `myRole`, `memberCount`)
  - `400 Bad Request` — invalid `projectId`
  - `401 Unauthorized`
  - `404 Not Found` — project does not exist, is soft-deleted, or caller is not a member

## 3.4 Update Project

**PATCH** `/projects/:projectId`

- Authentication: Required.
- Permission: `OWNER` only.
- Request body (at least one field required):

```json
{
  "title": "Updated Task Flow",
  "description": "Updated project description"
}
```

- Responses:
  - `200 OK` (updated project object)
  - `400 Bad Request`
  - `401 Unauthorized`
  - `403 Forbidden` — caller is a `MEMBER`
  - `404 Not Found` — project missing, soft-deleted, or caller is not a member

## 3.5 Delete Project

**DELETE** `/projects/:projectId`

- Authentication: Required.
- Permission: `OWNER` only.
- Behavior:
  - Soft-delete by setting `projects.deleted_at = now()`.
  - Preserve tasks, memberships, and invitation history.
  - Project becomes inaccessible via normal project endpoints (`404 Not Found`).
- Responses:
  - `204 No Content`
  - `400 Bad Request`
  - `401 Unauthorized`
  - `403 Forbidden` — caller is a `MEMBER`
  - `404 Not Found` — project missing, soft-deleted, or caller is not a member

## 3.6 Get Project Members

**GET** `/projects/:projectId/members`

- Authentication: Required (project `OWNER` or `MEMBER`).
- Query parameters: `page` (default `1`), `limit` (default `10`, max `100`).
- Behavior:
  - Return members of the active project along with their `projectRole` (`OWNER` | `MEMBER`), `joinedAt`, and basic user info (`id`, `name`, `email`, `avatarUrl`, `isDeleted`).
- Responses:
  - `200 OK` (paginated list with `meta`)
  - `400 Bad Request`
  - `401 Unauthorized`
  - `404 Not Found`

## 3.7 Update Project Member Role

**PATCH** `/projects/:projectId/members/:userId`

- Authentication: Required.
- Permission: `OWNER` only.
- Request body:

```json
{
  "role": "OWNER"
}
```

- Behavior:
  - Allowed values: `OWNER`, `MEMBER`.
  - Inside a transaction (with appropriate row lock on project's `OWNER` rows): if demoting an `OWNER` to `MEMBER`, reject if they are the last remaining active `OWNER` of the project.
- Responses:
  - `200 OK` (updated membership record)
  - `400 Bad Request`
  - `401 Unauthorized`
  - `403 Forbidden` — caller is a `MEMBER`
  - `404 Not Found` — project missing/soft-deleted, caller not a member, or target user is not a member
  - `409 Conflict` — cannot demote the last remaining `OWNER`

## 3.8 Remove Project Member

**DELETE** `/projects/:projectId/members/:userId`

- Authentication: Required.
- Permission: `OWNER` only.
- Behavior (atomic transaction):
  - Confirm target user is a member of the active project.
  - Prevent removal of the last remaining active `OWNER`.
  - **Unassign all tasks** assigned to `userId` in `projectId` (`SET assigned_to = NULL`).
  - Delete the `project_members` row. (Composite FK `RESTRICT` ensures this cannot happen without unassigning first.)
- Responses:
  - `204 No Content`
  - `400 Bad Request`
  - `401 Unauthorized`
  - `403 Forbidden` — caller is a `MEMBER`
  - `404 Not Found` — project missing/soft-deleted, caller not a member, or target user is not a member
  - `409 Conflict` — cannot remove the last remaining `OWNER`

---

# 4. Project Invitations

Project-scoped management base path: `/api/v1/projects/:projectId/invitations`
Invitation acceptance endpoint: `/api/v1/invitations/accept` (no `projectId` needed because the token identifies the project).

## 4.1 Invite Member

**POST** `/projects/:projectId/invitations`

- Authentication: Required.
- Permission: `OWNER` only.
- Request body:

```json
{
  "email": "member@example.com"
}
```

- Behavior:
  - Normalize `email` to lowercase.
  - Reject if an active user with that email is already a member of the project (`409 Conflict`).
  - Check existing `PENDING` invitation for `(project_id, email)`:
    - If non-expired (`expires_at > now()`), return `409 Conflict`.
    - If expired (`expires_at <= now()`), mark old invitation `REVOKED` (`revoked_at = now()`) before inserting the new row inside a transaction (satisfies partial unique index).
  - Generate a cryptographically random opaque token; store its SHA-256 hash (`expires_at = now() + 24h`).
  - Send invitation email via Resend (target: 15–20 seconds).
- Responses:
  - `201 Created` (invitation summary — **never return raw token or `tokenHash`**)
  - `400 Bad Request`
  - `401 Unauthorized`
  - `403 Forbidden` — caller is a `MEMBER`
  - `404 Not Found` — project missing/soft-deleted or caller is not a member
  - `409 Conflict` — user already a member or non-expired pending invitation exists

## 4.2 Get Project Invitations

**GET** `/projects/:projectId/invitations`

- Authentication: Required.
- Permission: `OWNER` only.
- Query parameters:

| Parameter | Type | Default | Constraints |
| --- | --- | --- | --- |
| `status` | enum | — | `PENDING` / `ACCEPTED` / `REVOKED` |
| `page` | integer | `1` | min `1` |
| `limit` | integer | `10` | min `1`, max `100` |

- Behavior:
  - Each returned invitation includes an `isExpired` boolean derived from `status === 'PENDING' && expiresAt <= now()`.
- Responses:
  - `200 OK` (paginated list with `meta`)
  - `400 Bad Request`
  - `401 Unauthorized`
  - `403 Forbidden` — caller is a `MEMBER`
  - `404 Not Found`

## 4.3 Revoke Invitation

**DELETE** `/projects/:projectId/invitations/:invitationId`

- Authentication: Required.
- Permission: `OWNER` only.
- Behavior:
  - Confirm invitation belongs to `:projectId` and has `status = PENDING`.
  - Set `status = REVOKED`, `revoked_at = now()`.
- Responses:
  - `204 No Content`
  - `400 Bad Request`
  - `401 Unauthorized`
  - `403 Forbidden` — caller is a `MEMBER`
  - `404 Not Found` — project or invitation not found
  - `409 Conflict` — invitation already `ACCEPTED` or `REVOKED`

## 4.4 Accept Invitation

**POST** `/invitations/accept`

- Authentication: Required (user must already be registered and verified; unregistered invitees must register and verify within the 24-hour window first).
- Request body:

```json
{
  "token": "<opaque_invitation_token>"
}
```

- Behavior (inside a transaction):
  - Hash token with SHA-256 and look up in `project_invitations`.
  - Confirm invitation exists, `status = PENDING`, and `expires_at > now()`.
  - Confirm linked project exists and `deleted_at IS NULL`.
  - Confirm authenticated user's email matches `invitation.email` exactly.
  - Confirm user is not already a member of the project.
  - Insert into `project_members` with `role = MEMBER`.
  - Update invitation to `status = ACCEPTED`, `accepted_at = now()`.
- Responses:
  - `200 OK` (returns `projectId`, `projectTitle`, `role: "MEMBER"`)
  - `400 Bad Request`
  - `401 Unauthorized`
  - `403 Forbidden` — authenticated email does not match the invited email
  - `409 Conflict` — user is already a member of the project
  - `422 Unprocessable Entity` — invalid, expired, accepted, revoked token, or project no longer active

---

# 5. Task Management

Base path: `/api/v1/projects/:projectId/tasks`

Task rules:
- `assignedTo` is optional (nullable). When non-null, it must refer to an active (non-deleted) member of `:projectId`.
- `createdBy` and `projectId` are immutable after creation.
- Any status transition between `TODO`, `IN_PROGRESS`, and `COMPLETED` is allowed in MVP.
- On creation (or when changing `dueDate`), `dueDate` cannot be in the past.

## 5.1 Create Task

**POST** `/projects/:projectId/tasks`

- Authentication: Required.
- Permission: `OWNER` only.
- Request body:

```json
{
  "title": "Implement authentication",
  "description": "Implement JWT access token auth and opaque verification tokens",
  "priority": "HIGH",
  "status": "TODO",
  "dueDate": "2027-01-15T18:00:00.000Z",
  "assignedTo": "102"
}
```

(`description`, `priority` [default `MEDIUM`], `status` [default `TODO`], `dueDate`, and `assignedTo` are optional.)

- Responses:
  - `201 Created`:

```json
{
  "success": true,
  "message": "Task created successfully",
  "data": {
    "id": "501",
    "projectId": "201",
    "title": "Implement authentication",
    "description": "Implement JWT access token auth and opaque verification tokens",
    "priority": "HIGH",
    "status": "TODO",
    "dueDate": "2027-01-15T18:00:00.000Z",
    "createdBy": "101",
    "assignedTo": "102",
    "createdAt": "2026-12-28T10:10:00.000Z",
    "updatedAt": "2026-12-28T10:10:00.000Z"
  }
}
```

  - `400 Bad Request`
  - `401 Unauthorized`
  - `403 Forbidden` — caller is a `MEMBER`
  - `404 Not Found` — project missing/soft-deleted or caller is not a member
  - `422 Unprocessable Entity` — `assignedTo` is not an active member of this project, or `dueDate` is in the past

## 5.2 Get Project Tasks

**GET** `/projects/:projectId/tasks`

- Authentication: Required (`OWNER` or `MEMBER`).
- Scoping:
  - `OWNER`: returns all tasks in the project.
  - `MEMBER`: returns **only** tasks where `assigned_to === currentUser.id`.
- Query parameters:

| Parameter | Type | Default | Constraints |
| --- | --- | --- | --- |
| `status` | enum | — | `TODO` / `IN_PROGRESS` / `COMPLETED` |
| `priority` | enum | — | `LOW` / `MEDIUM` / `HIGH` |
| `sortBy` | enum | `dueDate` | `dueDate` / `priority` |
| `order` | enum | `asc` | `asc` / `desc` |
| `page` | integer | `1` | min `1` |
| `limit` | integer | `10` | min `1`, max `100` |

> **Sorting Note:** PostgreSQL sorts `task_priority` by enum declaration order (`LOW` < `MEDIUM` < `HIGH`). Tasks with `due_date IS NULL` should sort last (`NULLS LAST`).

- Responses:
  - `200 OK` (paginated list with `meta`)
  - `400 Bad Request` — invalid filter/sort/pagination params
  - `401 Unauthorized`
  - `404 Not Found` — project missing/soft-deleted or caller is not a member

## 5.3 Get Task By ID

**GET** `/projects/:projectId/tasks/:taskId`

- Authentication: Required (`OWNER` or `MEMBER`).
- Behavior:
  - `OWNER` can retrieve any task in the project.
  - `MEMBER` can retrieve only tasks assigned to them.
- Responses:
  - `200 OK` (task object)
  - `400 Bad Request`
  - `401 Unauthorized`
  - `404 Not Found` — project missing/soft-deleted, caller not a member, task missing/wrong project, or `MEMBER` requesting another member's task

## 5.4 Update Task

**PATCH** `/projects/:projectId/tasks/:taskId`

- Authentication: Required.
- Permission: `OWNER` only.
- Request body (at least one allowed field required; `assignedTo: null` explicitly unassigns; `status` is also accepted here for `OWNER`s):

```json
{
  "title": "Implement secure authentication",
  "description": "Updated description",
  "priority": "HIGH",
  "status": "IN_PROGRESS",
  "dueDate": "2027-01-20T18:00:00.000Z",
  "assignedTo": "103"
}
```

- Behavior:
  - Update only provided fields.
  - Reject immutable fields (`projectId`, `createdBy`).
  - If `assignedTo` is provided and non-null, verify it is an active member of `:projectId`.
  - If `dueDate` is provided and changed (and non-null), verify it is not in the past.
- Responses:
  - `200 OK` (updated task object)
  - `400 Bad Request`
  - `401 Unauthorized`
  - `403 Forbidden` — caller is a `MEMBER`
  - `404 Not Found` — project or task not found / caller not a member
  - `422 Unprocessable Entity` — invalid assignee or new `dueDate` in the past

## 5.5 Delete Task

**DELETE** `/projects/:projectId/tasks/:taskId`

- Authentication: Required.
- Permission: `OWNER` only.
- Behavior:
  - Permanently delete the task belonging to `:projectId`.
- Responses:
  - `204 No Content`
  - `400 Bad Request`
  - `401 Unauthorized`
  - `403 Forbidden` — caller is a `MEMBER`
  - `404 Not Found` — project or task not found / caller not a member

## 5.6 Update Task Status

**PATCH** `/projects/:projectId/tasks/:taskId/status`

- Authentication: Required.
- Permission:
  - `OWNER`: any task in the project.
  - `MEMBER`: **only** tasks assigned to them.
- Request body:

```json
{
  "status": "IN_PROGRESS"
}
```

- Behavior:
  - Strict schema: reject any field other than `status`.
  - Verify task belongs to `:projectId`.
  - Verify `MEMBER` is the assigned user (return `404 Not Found` otherwise).
  - Update only `status`.
- Responses:
  - `200 OK` (updated task object)
  - `400 Bad Request`
  - `401 Unauthorized`
  - `404 Not Found` — project missing/soft-deleted, caller not a member, task missing, or `MEMBER` requesting another member's task

---

# 6. Platform Administration

Base path: `/api/v1/admin`

- Authentication: Required.
- Permission: platform `ADMIN` only (non-`ADMIN` receives `403 Forbidden`).
- Every mutating endpoint writes an append-only row to `admin_audit_logs` inside the same database transaction.

## 6.1 Get All Users

**GET** `/admin/users`

- Query parameters:

| Parameter | Type | Default | Constraints |
| --- | --- | --- | --- |
| `search` | string | — | case-insensitive match on `name` or `email` |
| `role` | enum | — | `ADMIN` / `USER` |
| `isVerified` | boolean | — | filter by verification status |
| `isBanned` | boolean | — | filter by ban status |
| `includeDeleted` | boolean | `false` | include soft-deleted accounts |
| `page` | integer | `1` | min `1` |
| `limit` | integer | `10` | min `1`, max `100` |

- Responses:
  - `200 OK` (paginated list with `meta`)
  - `400 Bad Request`
  - `401 Unauthorized`
  - `403 Forbidden`

## 6.2 Get User By ID

**GET** `/admin/users/:userId`

- Responses:
  - `200 OK` (user details including `isBanned`, `isVerified`, `deletedAt`, timestamps; **never** `password`)
  - `400 Bad Request`
  - `401 Unauthorized`
  - `403 Forbidden`
  - `404 Not Found`

## 6.3 Update User Role

**PATCH** `/admin/users/:userId/role`

- Request body:

```json
{
  "role": "ADMIN"
}
```

- Behavior:
  - Promote `USER` to `ADMIN` or demote `ADMIN` to `USER`.
  - Reject self-demotion/self-role-change (`409 Conflict`).
  - Reject demoting the last active (non-banned, non-deleted) platform `ADMIN` (`409 Conflict`).
  - Increment target user's `token_version` and write `admin_audit_logs`.
- Responses:
  - `200 OK`
  - `400 Bad Request`
  - `401 Unauthorized`
  - `403 Forbidden`
  - `404 Not Found`
  - `409 Conflict` — self-action or last active `ADMIN`

## 6.4 Ban User

**PATCH** `/admin/users/:userId/ban`

- Behavior:
  - Reject banning yourself (`409 Conflict`) or the last active `ADMIN` (`409 Conflict`).
  - Set `is_banned = true` and increment `token_version`.
  - **Preserve** memberships and task assignments (banning is reversible).
  - Identify any active projects where the user is the sole `OWNER` and store those IDs in `admin_audit_logs.metadata` (projects temporarily become ownerless until unbanned or reassigned).
- Responses:
  - `200 OK`
  - `400 Bad Request`
  - `401 Unauthorized`
  - `403 Forbidden`
  - `404 Not Found`
  - `409 Conflict` — self-ban, last active `ADMIN`, or user already banned

## 6.5 Unban User

**PATCH** `/admin/users/:userId/unban`

- Behavior:
  - Set `is_banned = false` and write `admin_audit_logs`.
  - User can authenticate again if verified and not soft-deleted.
- Responses:
  - `200 OK`
  - `400 Bad Request`
  - `401 Unauthorized`
  - `403 Forbidden`
  - `404 Not Found`
  - `409 Conflict` — user is not banned

## 6.6 Delete User (Soft Delete)

**DELETE** `/admin/users/:userId`

- Behavior (atomic transaction):
  - Reject deleting yourself (`409 Conflict`) or the last active `ADMIN` (`409 Conflict`).
  - Set `deleted_at = now()` and increment `token_version`.
  - Revoke all unconsumed `auth_tokens` for the user (`revoked_at = now()`).
  - Unassign all **open** tasks (`status IN ('TODO', 'IN_PROGRESS')`) assigned to the user (`assigned_to = NULL`).
  - Preserve `COMPLETED` task attribution, `created_by`, `invited_by`, `project_members`, and `admin_audit_logs`.
  - Record any active projects where the user was the sole `OWNER` in `admin_audit_logs.metadata`.
- Responses:
  - `204 No Content`
  - `400 Bad Request`
  - `401 Unauthorized`
  - `403 Forbidden`
  - `404 Not Found`
  - `409 Conflict` — self-delete, last active `ADMIN`, or already deleted

## 6.7 Update User Details

**PATCH** `/admin/users/:userId`

- Request body (at least one allowed field required):

```json
{
  "name": "Updated Name",
  "avatarUrl": "https://cdn.example.com/avatar.png"
}
```

- Behavior:
  - Update permitted profile details only; reject `password`, `role`, `isVerified`, `isBanned`, `deletedAt`, `tokenVersion`.
  - Write `admin_audit_logs`.
- Responses:
  - `200 OK`
  - `400 Bad Request`
  - `401 Unauthorized`
  - `403 Forbidden`
  - `404 Not Found`

## 6.8 Revoke Email Verification

**PATCH** `/admin/users/:userId/revoke-verification`

- Behavior (atomic transaction):
  - Set `is_verified = false` and increment `token_version`.
  - Set `revoked_at = now()` on all unconsumed, unrevoked `auth_tokens` for the user.
  - Write `admin_audit_logs`.
- Responses:
  - `200 OK`
  - `400 Bad Request`
  - `401 Unauthorized`
  - `403 Forbidden`
  - `404 Not Found`

---

# 7. Authorization Matrix

Access is evaluated across **two independent scopes**: platform role (`USER` / `ADMIN`) and per-project role (`OWNER` / `MEMBER`).

| Action | Platform `USER` (non-member) | Platform `ADMIN` (non-member) | Project `OWNER` | Project `MEMBER` |
| --- | --- | --- | --- | --- |
| Platform user management (`/admin/*`) | No (`403`) | Yes | No (`403`) | No (`403`) |
| Create project (`POST /projects`) | Yes (becomes `OWNER`) | Yes (becomes `OWNER`) | Yes (becomes `OWNER`) | Yes (becomes `OWNER`) |
| List own projects (`GET /projects`) | Own memberships only | Own memberships only | Own memberships only | Own memberships only |
| View project / members | No (`404`) | No (`404`) | Yes | Yes (read-only) |
| Update / soft-delete project | No (`404`) | No (`404`) | Yes | No (`403`) |
| Invite / list / revoke invitations | No (`404`) | No (`404`) | Yes | No (`403`) |
| Accept invitation (matching email) | Yes | Yes | N/A | N/A |
| Manage member roles / remove member | No (`404`) | No (`404`) | Yes | No (`403`) |
| Create / update / delete tasks | No (`404`) | No (`404`) | Yes | No (`403`) |
| View all project tasks | No (`404`) | No (`404`) | Yes | Own assigned only |
| View single task by ID | No (`404`) | No (`404`) | Yes | Assigned only (`404` otherwise) |
| Update task status (`/tasks/:id/status`) | No (`404`) | No (`404`) | Yes | Assigned only (`404` otherwise) |

> `ADMIN` grants zero implicit project access. An `ADMIN` who creates or joins a project follows that project's `OWNER`/`MEMBER` permissions.

---

# 8. General Business Rules

1. Only verified, non-banned, non-deleted users can log in or access protected endpoints.
2. Emails are normalized to lowercase everywhere.
3. Soft-deleted users do not permanently reserve their email address (`WHERE deleted_at IS NULL`).
4. Every active project must retain at least one `OWNER` during normal membership operations. Platform-level `ADMIN` ban/soft-delete is the explicit exception and is audit-logged with affected project IDs.
5. An `ADMIN` cannot demote, ban, or delete themselves, nor the last active platform `ADMIN`.
6. Project membership requires a valid, non-expired, matching-email invitation (except project creators, who become `OWNER` automatically).
7. At most one `PENDING` invitation may exist per `(project_id, email)`.
8. Invitations expire after 24 hours; email verification tokens expire after 24 hours; password reset tokens expire after 30 minutes.
9. Verification, password reset, and invitation tokens are cryptographically random opaque tokens stored only as SHA-256 hashes.
10. A non-null task assignee must be an active member of the same project (enforced via composite FK and service check).
11. Removing a project member atomically unassigns their tasks in that project before deleting the membership row.
12. Banning a user preserves memberships and task assignments; soft-deleting a user unassigns only open (`TODO`, `IN_PROGRESS`) tasks and preserves historical records.
13. Soft-deleted projects are inaccessible through normal project APIs.
14. Sensitive administrative actions must append a row to `admin_audit_logs`.

---

# 9. Out of Scope (v1.1)

- Subtask management (deferred to post-MVP).
- Label management (deferred to post-MVP).
- Refresh tokens and per-device session revocation.
- HTTP endpoints for reading/exporting `admin_audit_logs` (writing *is* in MVP).
- Task comments and activity feeds.
- Full-text search and cursor-based pagination.
- Real-time collaboration and WebSocket notifications.
- File upload APIs / task attachments.
- Recurring tasks.
