# Project Atlas API

Software for dispatch companies. NestJS + TypeORM + PostgreSQL. JWT auth with Passport. Swagger docs.

Came from the older, larger Atlas? Start with a new, empty database (another `DB_NAME`): the old one stays as it is, as a copy. Don't start this version on the old database.

## Run it locally

1. Create the database in your local Postgres:
   ```sql
   CREATE DATABASE atlas;
   ```
2. Copy `.env.example` to `.env` and fill in your Postgres password and two long random JWT secrets.
3. Install and start:
   ```
   npm install
   npm run start:dev
   ```
4. Open the docs: http://localhost:3000/docs

## Changing the tables

Atlas brings its own tables up to date when it starts, with the saved steps in `src/infrastructure/database/migrations`. If a step fails, Atlas doesn't start and nothing is changed.

Changed an entity? Start Atlas once so your database is up to date, then make a step, read it, and commit it:
```
npm run migration:generate -- src/infrastructure/database/migrations/WhatChanges
```
A renamed column comes out as "remove and add", which loses what is in it: write `ALTER TABLE ... RENAME COLUMN` by hand instead. A test fails when a step is missing.

"relation ... already exists" at the start means the database was made without steps (`DB_SYNCHRONIZE=true`, or an older Atlas). Use a new, empty database.

Live: see [GO-LIVE.md](GO-LIVE.md) (settings, backups, new versions). Make a backup before each new version: `npm run backup`.

## Tests

```
npm test
```

## Folder structure

```
src/
  main.ts                  app setup: /api/v1 prefix, DTO validation, hide @Exclude fields, Swagger
  app.module.ts            config, database, rate limiting, global guards
  common/                  shared by every module
    entities/              base columns: id, tenant_id, created_at, updated_at
    decorators/            @Public(), @CurrentUser()
    guards/                JWT guard (every route protected unless @Public)
    audit/                 audit log
  modules/
    auth/
      entities/            Tenant, User, RefreshToken, PasswordResetToken
      dto/                 request DTOs (validation + Swagger) and response shapes for Swagger
      auth.errors.ts       every auth error, using Nest's built-in exceptions
      auth.service.ts      business rules (TypeORM, JwtService, bcrypt)
      auth.controller.ts   routes
      jwt.strategy.ts      Passport JWT check
      auth.module.ts
```

## Auth endpoints (`/api/v1/auth`)

| Method | Route | Access |
|---|---|---|
| POST | /login | public, 5/min per IP |
| POST | /refresh | public (refresh token) |
| POST | /logout | signed in |
| GET | /me | signed in |
| POST | /forgot-password | public, 5/min per IP |
| POST | /reset-password | public, 5/min per IP |

Errors look like:
```json
{ "code": "EMAIL_ALREADY_REGISTERED", "message": "This email is already registered. Sign in or reset your password." }
```
