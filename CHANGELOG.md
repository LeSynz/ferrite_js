# Changelog

## 0.1.0

First release.

- Client for ferrite_db over JSON lines: `ferrite://` connection strings, TLS, SCRAM-SHA-256 and token login, a connection pool with pipelining, typed errors, and every command of the server. Also exported as `ferrite-db/client`.
- Schemas with `t` builders, validation, defaults, and types inferred from the schema (`Infer`, `Input`).
- Models with typed filters, updates, sorts and projections, `create`, `find`, `findOne`, `findById`, `updateOne`, `updateMany`, `replaceOne`, `deleteOne`, `deleteMany`, `findOneAndUpdate`, `findOneAndDelete`, `distinct`, `aggregate`, and `bind` for another database.
- Explicit indexes: `unique`, `index`, compound `schema.index()` and `syncIndexes()`.
- Works on Node 20+ and Bun, ESM and CommonJS, no runtime dependencies.
- Not included yet: the binary wire, populate, virtuals and middleware.
