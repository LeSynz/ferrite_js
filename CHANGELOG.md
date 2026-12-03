# Changelog

## 0.2.0

- `timestamps` option of `model()`: `createdAt` and `updatedAt`, set on create, update, replace and upsert, with the names configurable and each one optional. They are part of the model's types.
- `hooks` option of `model()`: `beforeCreate`, `afterCreate`, `beforeUpdate`, `afterUpdate`, `beforeReplace`, `afterReplace`, `beforeDelete` and `afterDelete`, typed from the schema, sync or async. A throwing `before` hook cancels the call. They run only for calls through the model, not `model.collection`.
- `computed` option of `model()`: plain functions of the stored document whose results are added to every read and to the model's types, never stored, and dropped from documents written back. Left out of `select()` results, and not visible to hooks.
- `populate`: `t.objectId().ref(Model)` (also as an array element) and `.populate("author")` on `find()`, or `{ populate: [...] }` in `findOne` and `findById`. The result type gets the document in place of the id, `null` where it is gone. It is two queries joined on the client (one `$in` find per path) rather than the server's `$lookup`, so the referenced model's computed fields apply. Top-level paths only, no nested populate, none for `findOneAnd*`.

## 0.1.0

First release.

- Client for ferrite_db over JSON lines: `ferrite://` connection strings, TLS, SCRAM-SHA-256 and token login, a connection pool with pipelining, typed errors, and every command of the server. Also exported as `ferrite-db/client`.
- Schemas with `t` builders, validation, defaults, and types inferred from the schema (`Infer`, `Input`).
- Models with typed filters, updates, sorts and projections, `create`, `find`, `findOne`, `findById`, `updateOne`, `updateMany`, `replaceOne`, `deleteOne`, `deleteMany`, `findOneAndUpdate`, `findOneAndDelete`, `distinct`, `aggregate`, and `bind` for another database.
- Explicit indexes: `unique`, `index`, compound `schema.index()` and `syncIndexes()`.
- Works on Node 20+ and Bun, ESM and CommonJS, no runtime dependencies.
- Not included yet: the binary wire, populate, virtuals and middleware.
