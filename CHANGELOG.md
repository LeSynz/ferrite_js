# Changelog

## 0.5.0

- Nested populate: a dotted path populates inside a populated document, so `Post.find().populate("author.org")` gives `author` as a document whose `org` is a document too. It works in `find`, `findOne` and `findById`, down several levels, and walks an array on the way element by element. Each level costs one more `find`.
- `findOneAndUpdate` and `findOneAndDelete` take `{ populate: ["author"] }` for the document they give back. The paths are checked before the write is sent, and the lookups run after it and after the `after` hooks, so one that fails does not undo the write.
- Timeouts per call, model or collection: `withTimeout(ms)` returns the same model (or collection) with its own limit for every request, `{ timeout }` in the options of `model()` sets the default of a model, and `client.command(request, { timeout })` sets it for a raw request. 0 means no limit. The lookups of `populate()` keep the limit of the models they go through.

## 0.4.0

- `.hidden()` on a top-level field (`passwordHash: t.string().hidden()`) leaves it out of every read of the model (`find`, `findOne`, `findById`, `findOneAnd*`, the result of `create`, populated documents) and out of the read type. The request carries `{ field: 0 }`, so the server does not send it. `select()` or the `projection` of `findOneAndUpdate` gives it back when it keeps the field. Writes, filters, sorts and hooks still see it, `Infer` of a `schema()` and `Input` keep it, and computed functions never get it. `Field` has a sixth type parameter (`Hid`, default `boolean`, so a `Field<unknown, unknown, boolean, boolean, unknown>` constraint still takes a hidden field) and `AnyField` takes any. `aggregate`, `distinct`, `model.collection` and the untyped client are not filtered.
- `ModelQuery` and the client `Query` are full promise-likes: they have `catch`, `finally`, `exec()` and a `Symbol.toStringTag`, and are assignable to `Promise<T[]>`. Each one still sends the find once.
- The README says the first user must be an admin on `*` and how to make it with the token, that `insertMany` gives one call the same timestamps (page with `_id` as a tiebreak), and that `after` hooks run when nothing matched.
- A refused connection, a reset, a host that does not resolve and the other socket errors before the TLS handshake are a `ConnectionError` (code `connection`, the socket error as `cause`) also with `tls=true`. `TlsError` is only for the handshake and the certificate.
- `timeout` now defaults to 30000 ms (it was 0, so a request on a connection whose peer vanished waited for the OS). 0 still means no limit. A request that timed out no longer keeps the process alive, and a connection that only has timed out requests left is dropped when it has been idle for `idleTimeout`. New `keepAlive` option (default 10000 ms, 0 is off) turns on TCP keepalive on every socket.
- `populate(path, { select })` cuts down the fields of the referenced model, as a list of names or a projection, and the result type follows. Without it every field of the referenced model is returned, except its `hidden()` ones.
- A string that is not an ObjectId (`findById("abc")`, `{ _id: "abc" }`, `new ObjectId("abc")`) throws a `BadRequestError` (code `bad_request`) that names the value, where it threw a `TypeError`. Code that caught the `TypeError` has to catch the new error.
- `ObjectId.toJSON()` returns the 24-character hex string, so `JSON.stringify` and `c.json(doc)` give hex strings, as with Mongoose. It used to give `{ "$oid": ... }`. The encoding sent to the server is unchanged, and so is how `Date` and the ESM/CommonJS brand work. Code that read `$oid` out of `JSON.stringify` output has to change.
- `UserInfo` has `role?` for users made with `role`. `Populated`, `Refs` and `PopulatePath` are exported, and generic helpers over `Shape`, `Schema`, `Model` and `Field` are covered by a type test.

## 0.3.0

- The binary wire: `format=binary` in the connection string or options now works, with the same values, pooling, pipelining, TLS and login as JSON lines. JSON lines stays the default. A string with a lone surrogate is refused with a `BadRequestError`, as the server does for JSON.
- `findOneAndUpdate` on a model takes `arrayFilters` and `projection`, typed as in `updateOne` and `select()`. A projected result has no computed fields.
- `$inc` keeps the `.min()` and `.max()` of the field: the bound is added to the filter (`$inc: { stock: -1 }` with `.min(0)` also needs `stock >= 1`, joined with `$and` if the filter has `stock`), so a write that would leave the range matches nothing and does not throw (a document that lacks an optional field starts from the amount, so it matches when the amount is in range). For `updateOne`, `updateMany` and `findOneAndUpdate`. An `$inc` toward a bound with `upsert: true`, or through `$[]`, `$[name]` or `$`, throws a `ValidationError`.
- An upsert that inserts follows the schema: defaults go in `$setOnInsert` for the top level fields the update and the filter don't write, and a required field that nothing makes is a `ValidationError` before anything is sent. This affects `updateOne`, `updateMany` and `findOneAndUpdate` with `upsert: true`. An upsert whose update lacks a required field (and the filter doesn't pin it) now throws even if the document exists, so put it in `$setOnInsert`.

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
