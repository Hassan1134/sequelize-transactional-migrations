# sequelize-transactional-migrations

Generate transactional PostgreSQL migrations from Sequelize model changes and
undo the highest **applied numeric revision** (128 sorts after 99).

## Benefits

- **Less manual migration work:** generate migrations from Sequelize model changes
  instead of writing every schema operation by hand.
- **Transactional schema changes:** each generated `up` and `down` runs in a
  managed PostgreSQL transaction, so a failed migration can roll back its changes.
- **Review before applying:** use `--preview` to inspect generated changes and
  `--dry-run` to check which applied migration would be undone.
- **Predictable rollback selection:** undo the highest applied numeric revision,
  
- **Fits existing Sequelize projects:** reuse your application's configuration,
  migration snapshots, and Sequelize CLI workflow with Sequelize 5 or 6.

## Install

Install the published package from npm in your application:

```sh
npm install --save-dev sequelize-transactional-migrations
```

The application must supply `sequelize`, `sequelize-cli`, and `pg`. Match CLI 5
with Sequelize 5, or CLI 6 with Sequelize 6. Keep your existing migration scripts
until you have reviewed a preview from this package.

```json
{
  "scripts": {
    "db:makemigrations": "sequelize-make-migration",
    "db:down:last:local": "sequelize-undo-last-migration --env local",
    "db:migrate:local": "sequelize-cli db:migrate --env local"
  }
}
```

```sh
npm run db:makemigrations -- --name update_fields --preview
npm run db:makemigrations -- --name update_fields
npm run db:migrate:local
npm run db:down:last:local -- --dry-run
npm run db:down:last:local
```

## Configuration

Run from your application's root, or pass `--cwd /path/to/project`. Reads its
CommonJS `.sequelizerc`; without one, defaults to `models`, `migrations`, and
`config/config.json`. Options override those paths:

- Both commands: `--cwd`, `--sequelizerc`, `--models-path`, `--migrations-path`, `--config`, `--help`.
- Generation: `--name` / `-n`, `--comment` / `-c`, `--preview` / `-p`.
- Rollback: `--env` (defaults to `NODE_ENV` or `development`), `--dry-run`.

Models must export a Sequelize instance, or the usual CommonJS model registry
with `sequelize`. Generation uses the environment loaded by the model registry.
Rollback config supports named environment objects and `use_env_variable`.
Custom SequelizeMeta table/schema names are supported. JSON/file metadata storage
is not supported. CLI and Sequelize resolve from the consuming application.

## Behavior and limits

- Uses existing `_current.json` snapshots and numeric migration filenames.
- Each generated `up` and `down` runs sequentially in a managed transaction.
- Index fields and options preserve nested `Sequelize.literal()`, `Sequelize.fn()`,
  and `Sequelize.col()` expressions, including those restored from JSON snapshots.
  Index changes preserve uniqueness and other supported options in both directions.
- Changes to existing types use explicit PostgreSQL casts. Nullable changes and
  enum additions/removals/reordering are emitted in both directions.
- Column generation errors include the table, attribute, database field, and
  property being processed, plus the original error. Model processing errors
  also include the model name. Explicit `defaultValue: null` is supported.
- Enum replacement requires valid existing data. Removed labels still present in
  rows, invalid casts, or NULL rows when setting NOT NULL cause rollback.
- Renaming an enum label is not a data migration. Edit the generated SQL when
  transforming data; review dependent views, shared enum types and constraints.
- Generation advances the snapshot, not the database. Existing applied drift
  requires a corrective migration; this tool does not introspect/repair drift.
- If generation is interrupted between writing a migration and its snapshot,
  the next generation checks `_current.pending.json` and recovers only when
  the files still match the generated content. Edited files require manual review.
- Review migrations before applying. Dropped data cannot be recovered by restoring
  only a table definition. `--execute` is intentionally rejected.
- Custom serializers, ESM model registries, TypeScript loaders and Sequelize 7
  alpha are not supported. The upstream difference engine has limitations for
  complex index and datatype changes; review generated output.

## Compatibility

Targets Node.js 18.20+ and Sequelize `^5.22.5 || ^6.3.0` with PostgreSQL.
Sequelize 6 is the current stable major; v7 is alpha and changes package names
and APIs: https://sequelize.org/releases/ . Older unsupported Node/Sequelize
majors are not claimed compatible. PostgreSQL support also depends on your ORM
and pg driver versions. See `COMPATIBILITY.md` for locally verified versions.

The CI workflow tests older and current ORM versions across Node releases with
PostgreSQL 16. Unit tests simulate transactions; the integration test applies
and undoes migrations against PostgreSQL when `TEST_DATABASE_URL` is set.

Node.js **26.14.0 LTS**, Sequelize **6.37.8**, and sequelize-cli **6.6.5** are
within the supported ranges. The full suite passed on Windows with that exact
combination and pg 8.23.0 (35 passed, one live database test skipped). CI also
includes this pinned combination with PostgreSQL 16. See `COMPATIBILITY.md` for
the verification details and database testing limits.

## Development and packing

```sh
npm install
npm test
npm pack
```

To run the database test locally, supply a disposable PostgreSQL database URL:

```sh
TEST_DATABASE_URL=postgres://user:password@localhost:5432/test_db npm test
```

The test creates and removes its own tables in that database.

`npm pack` creates an installable `.tgz`. The package has no runtime dependencies;
Sequelize, Sequelize CLI, and pg are peers supplied by the application. The package allowlist excludes tests,
application models, environment files and migration snapshots. No application
files are modified on installation. No install hooks run. The package is published
on npm under the MIT license.

Programmatic exports: `renderMigration(previousTables, currentTables, info)` and
`selectLatestMigration(appliedFilenames)`.
