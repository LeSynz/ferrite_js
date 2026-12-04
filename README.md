# ferrite-db

A TypeScript client and typed models for [ferrite_db](https://github.com/LeSynz/ferrite_db), a MongoDB-style document database server written in Rust. It runs on Node 20+ and on Bun, has no runtime dependencies, and the types of your documents, filters, updates and projections come from the schema you write, with no second interface to keep in step.

It speaks ferrite's JSON-lines protocol over `node:net` and `node:tls`, with SCRAM-SHA-256 and token login, a small connection pool, and pipelining. The package is `0.5.0`, so expect rough edges (see [Limits](#limits)).

## Install

```sh
npm i ferrite-db
# or
bun add ferrite-db
```

It ships ESM and CommonJS builds with type declarations. You also need a server. On Ubuntu and Debian this installs `ferrite_db` as a systemd service:

```sh
curl -fsSL https://raw.githubusercontent.com/LeSynz/ferrite_db/main/install.sh | sh
```

It listens on `127.0.0.1:7878`. Until the first user is created, anyone who can reach it can log in, so keep it on loopback or create a user (see [the server README](https://github.com/LeSynz/ferrite_db#users)). For a quick try without installing, `cargo run` in a checkout of the server does the same thing.

## Quick start

```ts
import { connect, model, t, type Infer } from "ferrite-db";

const User = model("users", {
	name: t.string().trim(),
	email: t.string().lowercase().unique(),
	age: t.int().optional(),
	score: t.float().default(0),
	tags: t.array(t.string()),
	createdAt: t.date().default(() => new Date()),
});
type User = Infer<typeof User>;

const client = await connect("ferrite://127.0.0.1:7878/shop");

await User.create({ name: " Ada ", email: "ADA@example.dev", age: 36, tags: ["admin"] });

const adults: User[] = await User.find({ age: { $gt: 18 } }).sort({ name: 1 }).limit(10);

await User.updateOne({ email: "ada@example.dev" }, { $inc: { score: 1.5 }, $push: { tags: "founder" } });

await client.close();
```

`connect()` opens the connection and, for the first client, makes it the one models use. A model made before `connect()` is fine, but using it before then throws `NotConnectedError` straight away instead of waiting. `examples/quickstart.ts` is this, and runs.

## Connecting

```ts
import { connect } from "ferrite-db";

const client = await connect("ferrite://alice:s3cret@db.example.com:7878/shop?tls=true&caFile=/etc/ferrite/ca.pem");
```

The string is `ferrite://[user:password@]host[:port][/database][?options]`. The path is the database that `client.db()` and models use. Percent-encode `@`, `:` and `/` in a password. The host defaults to `127.0.0.1` and the port to `7878`. IPv6 hosts are written `[::1]:7878`.

Every option can be given in the string or as an object, and an object passed as the second argument wins over the string:

```ts
const client = await connect("ferrite://127.0.0.1/shop", { poolSize: 8, timeout: 5000 });
// or: connect({ host: "127.0.0.1", database: "shop", poolSize: 8 })
```

| option | default | meaning |
|---|---|---|
| `host`, `port` | `127.0.0.1`, `7878` | where the server is |
| `database` | none | the default database, the path of the string |
| `user`, `password` | none | log in with SCRAM-SHA-256. The password never crosses the connection |
| `token` | none | log in with the server's admin token. Not together with `user` |
| `tls` | `false` | encrypt the connection |
| `caFile` | system roots | PEM file of the CA to trust, for a self-signed server certificate |
| `certFile`, `keyFile` | none | a client certificate. They go together |
| `tlsInsecure` | `false` | skip checking the server certificate. Only for testing |
| `poolSize` | `4` | connections in the pool, opened when needed (1 to 256) |
| `pipeline` | `8` | requests on the wire at once on one connection (1 to 1024) |
| `connectTimeout` | `10000` | ms to open a connection. 0 is no limit |
| `timeout` | `30000` | ms for one request, from the call to the reply. 0 is no limit. A request that runs out fails alone with `TimeoutError`, and the connection and the requests on it carry on |
| `keepAlive` | `10000` | TCP keepalive: probes start after a connection was quiet this long, so a peer that vanished without a reset (a power cut, a cut cable) is noticed. 0 is off |
| `idleTimeout` | `30000` | ms before an unused connection is closed (the server drops one after 60 s) |
| `tagFloats` | `false` | the untyped client returns floats as `Float` instances, see [The untyped client](#the-untyped-client) |
| `maxLine` | 128 MiB | the longest reply (a line, or a message on the binary wire), in bytes |
| `format` | `json` | `json` for JSON lines, `binary` for the [binary wire](#binary-wire) |
| `setDefault` | `true` | make this client the default for models that have no `db` |

The `tls` options need `tls=true`, and the connection string and object forms take the same names. With a user and password or a token, set `tls=true` on anything that is not loopback: without it the token and the data are sent in plain text. A wrong login fails in `connect()` with an `AuthenticationError`. The server locks an address out for a minute after five wrong logins (error code `limit`).

`connect()` checks the server and the login before it returns. Requests are spread over the pool, up to `pipeline` at a time on each connection. A connection that is lost is replaced on the next request, and the request that was in flight fails with `ConnectionLostError`. It is not retried, since a write may have gone through. If the peer vanishes without closing the socket, nothing tells the client, and a request in flight fails with `TimeoutError` when `timeout` runs out (30 s unless you change it); keepalive finds a dead connection that is idle. `connect()` does not retry either: if the server may be restarting when your app starts, retry around it (a `ConnectionError` with `cause.code` of `ECONNREFUSED`). If the login is refused on such a reconnect (the password was changed, say), the client does not try again: every request fails with that `AuthenticationError` until you close the client and connect with the new login, so the server's lockout is not set off. A request longer than 16 MiB, the most the server takes, is refused at once with `LimitError` and nothing is sent.

`timeout` can also be set for one call, one model or one collection. `withTimeout(ms)` gives the same model (or collection) with its own limit for every request, in place of the client's, and 0 means no limit. `{ timeout }` in the options of `model()` makes it the default of that model. `client.command(request, { timeout })` takes it for a raw request.

```ts
await User.withTimeout(500).find({ age: { $gt: 18 } }); // TimeoutError after 500 ms
await Report.withTimeout(0).aggregate(pipeline);        // no limit, whatever the client says
const Quick = model("sessions", { token: t.string() }, { timeout: 200 });
```

The lookups of `populate()` are separate requests made through the other models, so they keep those models' own limit. A request that times out may still have been done by the server, as with the client's `timeout`.

The password or token is kept out of `util.inspect` and `JSON.stringify` of a client, a model and the settings, which print `[redacted]`.

### The first user

The server's token logs in as an admin on every database, and it is the way to make the first user. That user has to be an admin on `*` (`role: "admin"`, or a grant on `"*"`): a `createUser` with a database-scoped grant first fails with an `InvalidError`, since there would be nobody left to make the others. So connect with the token, make the admin, then the users with their own grants:

```ts
// the token is FERRITE_TOKEN on the server
const root = await connect("ferrite://127.0.0.1", { token: process.env.FERRITE_TOKEN });
await root.createUser({ user: "boss", password: "a long password", role: "admin" }); // the same as grants: [{ db: "*", role: "admin" }]
await root.createUser({ user: "shop", password: "another long one", grants: [{ db: "shop", role: "readWrite" }] });
await root.close();

// SCRAM: the password stays on your side
const client = await connect("ferrite://shop:another%20long%20one@127.0.0.1/shop");
```

Once there has been a user, every new connection has to log in, with the token or as a user, even if all the users are dropped again, and the last admin on `*` can't be removed. The password of `createUser` does cross the connection, so use `tls=true` for it.

### Binary wire

`ferrite://host/shop?format=binary` (or `{ format: "binary" }`) makes the connection speak the server's binary format instead of JSON lines. Nothing else changes: the same calls give the same values (`ObjectId`, `Date`, `Float`, bigint), and pooling, pipelining, TLS, login and errors work as before. JSON stays the default.

It helps with big batches and big replies, where there is no text to build or parse: on a local server an `insertMany` of 50,000 documents took about 30% less time and a `find` of 250,000 about 25% less. Small requests are about the same. Use JSON when you want to read the traffic with `nc` or a proxy. A reply longer than `maxLine`, or one that is not a valid message, fails the request with a `ProtocolError` and drops the connection.

## Schemas

A schema is an object of `t` fields. `model(name, shape)` makes the schema for you, and `_id` (an `ObjectId`) is added.

`JSON.stringify` writes an `ObjectId` as its 24-character hex string, so a document can go straight into a response body (`c.json(doc)`). Dates are ISO strings as for any `Date`. What goes to the server is not changed: it is still `{"$oid": ...}` there.

`schema(shape).parse(body)` checks any value against a schema and returns it typed, or throws a `ValidationError` with `issues`. It works as a request-body validator. For a helper that takes any schema or model, the types `Shape`, `Schema<S>`, `Model<S, X>`, `Field`, `Infer` and `Input` are exported.

```ts
import { t } from "ferrite-db";

t.string()      // .min(n) .max(n) .length(n) .regex(re, message?) .trim() .lowercase() .uppercase()
t.int()         // .min(n) .max(n). A safe integer, stored as an Int (i64)
t.float()       // .min(n) .max(n). A finite number, stored as a Float (f64)
t.bigint()      // .min(n) .max(n). An Int beyond 2^53, as a bigint
t.boolean()
t.date()        // .min(date) .max(date)
t.objectId()
t.array(t.string())          // .min(n) .max(n) items
t.object({ city: t.string() })
t.enum(["admin", "member"])  // strings or numbers
t.literal("v1")
t.union([t.string(), t.int()])
t.any()
```

Modifiers work on every field and return a new one:

```ts
t.string().optional()          // the key can be missing: `name?: string`
t.string().nullable()          // string | null. Independent of optional
t.int().default(0)             // filled in by create(); the key is optional on input, present on output
t.date().default(() => new Date())   // a function runs on each create. A plain value is copied for each, so a Date or array is never shared
t.string().unique()            // an index, see Indexes
t.string().index()
t.int().validate((n) => n % 2 === 0, "must be even")
```

`create()` and `replaceOne()` parse the input first: types are checked, `trim`, `lowercase` and `uppercase` are applied, defaults are filled in, and unknown fields are an error. Every problem is collected, and nothing is sent if there is one:

```ts
import { ValidationError } from "ferrite-db";

try {
	await User.create({ name: "Ada", email: "ada@example.dev", age: 1.5, extra: true } as never);
} catch (error) {
	if (error instanceof ValidationError) {
		console.log(error.issues);
		// [{ path: "age", message: "expected an integer, got number" },
		//  { path: "tags", message: "required" }, { path: "extra", message: "unknown field" }]
	}
}
```

`$set` values and the other update operators are checked against the field they touch too. Reads are not validated: the server is the source of truth, and documents are only decoded (dates, ObjectIds, bigints and floats).

### Int, float and bigint

JavaScript has one number type, and ferrite has `Int` (64-bit) and `Float` (64-bit). If the client guessed from the value, `1.0` would be written as the integer `1`, and `$inc` and sorting would behave differently once the two are mixed in one field. So the schema decides: `t.int()` writes an Int and rejects `1.5`, `t.float()` writes a Float even for `1`. On read both come back as `number`.

An `Int` can hold values a JS number cannot (above 2^53). `t.int()` rejects unsafe integers, and `t.bigint()` is the field for them: it takes and returns a `bigint`. The client reads the wire without losing precision, so a large `bigint` round trips.

### Types from a schema

```ts
import { model, t, type Infer, type Input } from "ferrite-db";

const Post = model("posts", { title: t.string(), draft: t.boolean().default(true) });
type Post = Infer<typeof Post>;       // { _id: ObjectId; title: string; draft: boolean }
type NewPost = Input<typeof Post>;    // { _id?: ObjectId; title: string; draft?: boolean }
```

Use `schema({...})` instead of a plain object when you need to chain `.index()` (see Indexes). `model` takes either.

## Queries

```ts
const page = await User.find({ age: { $gte: 18 }, "address.city": "Leeds" })
	.sort({ age: -1, name: 1 })
	.skip(20)
	.limit(10);
```

`find()` returns a query that has not been sent. `await` it, or call `toArray()` (or `exec()`, for Mongoose habits), to send it. It is a full promise-like: it has `then`, `catch` and `finally`, and fits where a `Promise` is expected (`Promise.all`, a function that takes `Promise<unknown>`). Each of them sends the find, so use one per query. Each call (`sort`, `skip`, `limit`, `select`) gives a new query, so one can be kept and refined in different ways. `first()` gives one document or `null`, and `count()` the number of documents the filter matches, ignoring `skip` and `limit`.

A filter, an update or `arrayFilters` that holds `undefined` is refused with a `BadRequestError` that names the path (`filter.age is undefined`), since it would be left out when sent and `{ age: undefined }` would match everything. Use `null` or leave the key out. Documents you `create` or `replaceOne` still drop their `undefined` fields.

Filters are checked against the schema. Field names, dotted paths through objects and arrays (`"address.city"`, `"items.sku"`), the operators each field type allows, and the type of each value:

```ts
await User.find({ agee: 1 });                     // compile error: no such field
await User.find({ name: { $gt: 5 } });            // compile error: a string is compared with a string
await User.find({ $or: [{ age: { $lt: 18 } }, { tags: { $all: ["admin"] } }] }); // fine
```

Supported: equality, `$gt`, `$gte`, `$lt`, `$lte`, `$ne`, `$in`, `$nin`, `$exists`, `$not`, `$mod`, `$type`, `$regex`, `$and`, `$or`, `$nor`, and for arrays `$all`, `$size` and `$elemMatch`. `_id` takes an `ObjectId` or its 24-character hex string. Any other string throws a `BadRequestError` that says which value, so a route can answer 400 for `GET /posts/abc`.

The rest of the read methods:

```ts
await User.findOne({ email: "ada@example.dev" });  // Doc | null
await User.findById(id);                           // id is an ObjectId or hex string
await User.count({ age: { $gt: 18 } });
await User.exists({ email: "ada@example.dev" });
await User.distinct("tags");                       // each value once, decoded
```

### Projections with `select`

`select()` takes fields to keep or fields to leave out, and the result type follows. Pass it as a literal:

```ts
const names = await User.find({}).select({ name: 1, age: 1 });
// { _id: ObjectId; name: string; age?: number }[]

const slim = await User.find({}).select({ _id: 0, tags: 0 });
// the document without _id and tags
```

You can't mix keeping and leaving out, except that `_id` can be left out of a list of kept fields. `{ tags: { $slice: 3 } }` limits an array. A nested path (`"address.city": 1`) gives a deep partial of the document type.

### Hidden fields

`.hidden()` on a top-level field keeps it out of what the model reads, so a password hash does not end up in a response by accident:

```ts
const User = model("users", { email: t.string(), passwordHash: t.string().hidden() });

const ada = await User.create({ email: "ada@example.dev", passwordHash: await hash("pw") });
ada;                                                           // { _id, email }, and the type has no passwordHash
await User.find({ passwordHash: stored });                     // filters and sorts still take it
await User.find({ email }).select({ passwordHash: 1 }).first(); // { _id, passwordHash }: asked for by name
```

- It is left out of `find`, `findOne`, `findById`, `findOneAndUpdate`, `findOneAndDelete`, the result of `create` and populated documents, in the types too. A read adds `{ passwordHash: 0 }` to the projection it sends, so the server leaves it out and it does not travel. Only `create` strips it on the client, since nothing was read.
- `select()`, or the `projection` of `findOneAndUpdate`, gives it back when it keeps the field (`{ passwordHash: 1 }`, alone or with others). A projection that only leaves fields out (`{ name: 0 }`) still hides it. `findOne` and `findById` have no projection, so use `find(...).select(...).first()`. In `populate(path, { select })` the types do not let you name a hidden field.
- Writes take it like any field: it is required in `create` if the schema says so, and `$set`, `$inc` and the rest work. Filters, sorts and indexes on it work. `Input` has it, and `Infer` of a `schema()` has it. `Infer<typeof User>` of a model is what is read, so it does not.
- Hooks see it: `beforeCreate` can hash the value, and `afterCreate` gets the stored document with it, while the document `create` returns does not.
- Computed functions never get it, and their `doc` type has no such key, since a read fetches without it.
- `replaceOne` replaces the whole document, so a required hidden field has to be given again, and a document you read can't go back whole. Use update operators for the other fields.
- Not hidden: `aggregate`, `distinct`, `model.collection` and the untyped client, which give what is stored. A `.hidden()` on a nested field does nothing.

## Updates

```ts
await User.updateOne({ email: "ada@example.dev" }, { $set: { name: "Ada L" }, $inc: { score: 1 } });
await User.updateMany({}, { $addToSet: { tags: "member" } });
await User.replaceOne({ email: "ada@example.dev" }, { name: "Ada", email: "ada@example.dev", tags: [] }); // keeps _id
await User.deleteOne({ email: "bob@example.dev" });
await User.deleteMany({ age: { $lt: 18 } });   // the filter is required: {} deletes everything
```

The operators are `$set`, `$unset`, `$inc`, `$mul`, `$min`, `$max`, `$rename`, `$push` (with `$each`, `$position`, `$sort`, `$slice`), `$addToSet`, `$pop`, `$pull`, `$pullAll`, `$bit`, `$currentDate` and `$setOnInsert`. Values and paths are checked against the schema: `$inc` on a string, `$push` of the wrong type, or an unknown path is a compile error, and a runtime `ValidationError` if the types were bypassed. At runtime `$unset` of a required path (not `optional()`, no default) and `$rename` to a path the schema doesn't have are a `ValidationError` too. Whole-number floats stay floats on the wire.

`$inc` keeps the `.min()` and `.max()` of the field (int, float and bigint). The server can't know the bounds and the client can't know the stored value, so a bound goes into the filter: `$inc: { stock: -1 }` on `t.int().min(0)` is sent with `stock >= 1` added, and `$inc: { stock: 3 }` with `.max(10)` with `stock <= 7`. A document that would leave the range does not match, so the call matches nothing (`{ count: 0 }`, or `null` from `findOneAndUpdate`) and does not throw. It is added to `updateOne`, `updateMany` and `findOneAndUpdate`, only for an `$inc` that moves toward a bound, and after the `beforeUpdate` hook (hooks see your filter without it). If the filter already has the field, the two are joined with `$and`. A document that lacks an optional field starts from the amount, so it matches when the amount itself is in range. Only `$inc` is looked at: `$set`, `$mul` and the others are not checked against `.min()` and `.max()`.

An upsert can't work this way, since a filter that does not match inserts a document. So an `$inc` toward a bound with `upsert: true` throws a `ValidationError` before anything is sent, as does one through `$`, `$[]` or `$[name]` (a filter can't say that). An `$inc` away from the bounds is fine in an upsert.

`updateOne` and `updateMany` return `{ count, upsertedId? }`. `deleteOne` and `deleteMany` return `{ deleted }`.

### Array filters

`$[]` updates every element of an array and `$[name]` the ones an array filter lets through. Pass the filters as a literal so the names are known:

```ts
const Order = model("orders", {
	items: t.array(t.object({ sku: t.string(), qty: t.int(), price: t.float() })),
});

await Order.updateOne(
	{ _id: orderId },
	{ $set: { "items.$[big].qty": 0 }, $inc: { "items.$[big].price": 0.5 } },
	{ arrayFilters: [{ "big.qty": { $gte: 5 } }] },
);
await Order.updateMany({}, { $set: { "items.$[].qty": 1 } });
```

### Upsert

```ts
const result = await User.updateOne(
	{ email: "new@example.dev" },
	{ $set: { name: "New" }, $setOnInsert: { tags: [] } },
	{ upsert: true },
);
result.upsertedId; // set when a document was inserted
```

An upsert that inserts makes a document that follows the schema, as `create()` does. The defaults of the top level fields that nothing writes go in `$setOnInsert` (so a document that matches is not touched), and a field is left out when the update writes it in any operator or the filter pins it by equality (`{ score: 3 }`, `$eq`, inside `$and`). `createdAt` of `timestamps` goes in `$setOnInsert` the same way. This holds for `updateOne`, `updateMany` and `findOneAndUpdate`, and `replaceOne` validates the whole document as before.

Whether an upsert inserts is only known to the server, so the check on required fields runs on every upsert, before anything is sent: each required top level field must come from an equality in the filter, `$set`, `$setOnInsert`, `$inc`, `$push` or another operator that creates it, or a `ValidationError` lists the ones that can't. An update with `$rename` is not checked and gets no defaults, since where its fields end up is not known here. Hooks run first, so the check sees the update a `beforeUpdate` hook returned.

The filter's values are still used as written (not trimmed or lowercased), and nested required fields and the defaults of nested fields are not checked or filled in.

### Find and change in one step

```ts
const before = await User.findOneAndUpdate({ email: "ada@example.dev" }, { $inc: { score: 1 } });
const after = await User.findOneAndUpdate({ email: "ada@example.dev" }, { $inc: { score: 1 } }, { returnDocument: "after" });
const gone = await User.findOneAndDelete({ email: "bob@example.dev" }, { sort: { createdAt: 1 } });
```

The find and the change happen under one lock on the server. They return the document, or `null` if nothing matched. The default is the document `before` the change.

`findOneAndUpdate` also takes `arrayFilters` (as in `updateOne`) and a `projection` (as in `select()`, typed the same way, so pass it as a literal). A projected result is a partial document, typed like a `select()` result, and has no computed fields:

```ts
const row = await Order.findOneAndUpdate(
	{ _id: orderId },
	{ $inc: { "items.$[big].qty": 1 } },
	{ arrayFilters: [{ "big.qty": { $gte: 5 } }], projection: { status: 1 }, returnDocument: "after" },
); // { _id, status } or null
```

## Timestamps

```ts
const Post = model("posts", { title: t.string() }, { timestamps: true });
const post = await Post.create({ title: "Hi" }); // { _id, title, createdAt, updatedAt }
await Post.updateOne({ _id: post._id }, { $set: { title: "Hello" } }); // updatedAt is now
```

`timestamps: true` adds `createdAt` and `updatedAt` (dates) to the schema and to `Infer`; they are optional in `create`. The time is the clock of the process that calls, not the server's. `create` and `insertMany` set both (the same time for one call, unless you pass your own). `updateOne`, `updateMany`, `findOneAndUpdate` and `replaceOne` set `updatedAt`, and an upsert also sets `createdAt` through `$setOnInsert`. Other names, or one of them left out:

```ts
model("posts", shape, { timestamps: { createdAt: "created", updatedAt: false } });
```

Things to know:

- An update that changes nothing (`{}` or `{ $set: {} }`) does not set `updatedAt`. With `upsert` the document that is inserted still gets both, from the schema defaults.
- A path you write yourself (in `$set`, `$currentDate` and so on) is left alone, since the server refuses two updates of one path.
- `replaceOne` always sets a new `updatedAt`. It replaces the whole document, so give it the `createdAt` you read (a document from `findOne` has it), or it becomes the time of the replace.
- Only calls through the model stamp. `Post.collection` and `db.collection()` write what you give them.
- The shape can't have a field of the same name: `model()` throws.
- `insertMany` (and `create` with an array) gives every document of one call the same `createdAt` and `updatedAt`. Sorting by `createdAt` alone then ties inside a batch, and `skip`/`limit` paging over the ties is not stable. Add `_id` as a tiebreak: `sort({ createdAt: -1, _id: -1 })`.

## Hooks

```ts
const User = model("users", { email: t.string(), password: t.string() }, {
	hooks: {
		beforeCreate: async (doc) => ({ ...doc, password: await hash(doc.password) }),
		afterDelete: (result, filter) => audit("users deleted", result.deleted, filter),
	},
});
```

Plain functions in the options of `model()`, typed from the schema, sync or async. No `this`: a `before` hook gets the arguments of the call and returns what is sent, so it can change them.

| Method | Hooks |
| --- | --- |
| `create`, `insertMany` | `beforeCreate(doc)` returns the doc, `afterCreate(doc)` gets the stored doc with its `_id`. Both run for each document. |
| `updateOne`, `updateMany`, `findOneAndUpdate` | `beforeUpdate(filter, update)` returns the update, `afterUpdate(result, filter, update)` |
| `replaceOne` | `beforeReplace(filter, doc)` returns the doc, `afterReplace(result, filter, doc)` |
| `deleteOne`, `deleteMany`, `findOneAndDelete` | `beforeDelete(filter)`, `afterDelete(result, filter)` |

`result` is what the method returns (`{ count }` or `{ deleted }`). For `findOneAndUpdate` and `findOneAndDelete` it is `{ count: 1 }` or `{ deleted: 1 }` if a document was returned and `0` if not. The `after` hooks get the update or doc the `before` hook returned (without the timestamps).

- A `before` hook that throws cancels the call and nothing is sent. A filter with an `undefined` in it is refused before any hook runs. An `after` hook that throws rejects the call, but the write is done.
- `beforeCreate` runs before the schema parses the document, so it can fix up or hash a value that would not pass yet. What it returns is then validated, and the timestamps are added after it.
- `beforeUpdate` and `beforeReplace` also run first: the timestamps are added to what they return, so `updatedAt` is never lost. A hook that returns an empty update sends nothing, and no `updatedAt`.
- `create` with an array and `insertMany` start the hooks of all documents at once, not one after the other.
- Only calls through the model run hooks. `User.collection` and `db.collection()` don't, and neither does anything done on the server.
- `bind()` keeps the hooks.
- The `after` hooks run even when nothing matched: `afterUpdate` gets `{ count: 0 }` and `afterDelete` gets `{ deleted: 0 }`, also for a `findOneAndUpdate` or `findOneAndDelete` that found nothing. Check the result first if the hook should only act on a change:

```ts
afterDelete: (result, filter) => {
	if (result.deleted === 0) return;
	return audit("users deleted", result.deleted, filter);
},
```

## Computed fields

```ts
const User = model("users", { first: t.string(), last: t.string() }, {
	computed: { fullName: (u) => `${u.first} ${u.last}` },
});
const user = await User.create({ first: "Ada", last: "Lovelace" });
user.fullName; // "Ada Lovelace", a string in the type
```

Plain functions of the stored document, sync only, in the options of `model()`. Each one gets the document as the schema has it (defaults filled in, timestamps included, without the other computed fields). The results are added to `find`, `findOne`, `findById`, the result of `create`, and the documents `findOneAndUpdate` and `findOneAndDelete` return, and to `Infer`. They are worked out on every read, and never stored.

- They are not fields. They are not in the types of filters, sorts, projections or updates, and they are not in `Input`. This is checked by the types only: a filter on one at runtime matches nothing, and a `$set` of one is refused like any unknown field.
- A document you read can be passed back. A computed key in what you give `create`, `insertMany` or `replaceOne` is dropped before it is validated, so it is never sent.
- `select()` results and `findOneAndUpdate` results with a `projection` do not have them, since a projected document is not whole. The functions are not called for it.
- Hooks see the stored fields only: `beforeCreate` and `beforeReplace` get the input without computed keys, and `afterCreate` gets the stored document, not the one `create` returns. The other hooks only get filters, updates and counts.
- A name that is a field of the schema (`_id` or a timestamp too) throws in `model()`.
- A function that throws rejects the read. `aggregate` and `distinct` give stored values only, and `model.collection` gives the documents as the server has them.
- `bind()` keeps them. There are no getters or setters on fields: call a helper function where you need one.

## Populate

```ts
const User = model("users", { name: t.string() });
const Tag = model("tags", { label: t.string() });
const Post = model("posts", {
	title: t.string(),
	author: t.objectId().ref(User),
	tags: t.array(t.objectId().ref(Tag)),
});

const posts = await Post.find().populate("author", "tags");
posts[0].author.name; // author is { _id, name } | null, not an ObjectId
posts[0].tags;        // ({ _id, label } | null)[]
await Post.findOne({ title: "Hi" }, { populate: ["author"] });
await Post.findById(id, { populate: ["author"] });

// only some fields of the referenced model: names to keep, or a projection
await Post.find().populate("author", { select: ["name", "email"] });   // author is { _id, name, email } | null
await Post.find().populate("author", { select: { passwordHash: 0 } }); // everything but passwordHash
```

`t.objectId().ref(Model)` marks a field (or an array element) as the id of a document of that model. It is stored as a plain ObjectId, and `populate()` replaces the ids in the result by the documents, in the result type too. The other paths keep their types. Populating a path that is not a reference is a type error, and throws a `TypeError` at runtime before anything is sent. `findOneAndUpdate` and `findOneAndDelete` take `{ populate: ["author"] }` too, for the document they give back (the one before or after the change, as `returnDocument` says; the paths are checked before the write is sent, the lookups run after it and after the `after` hooks, so one that fails does not undo the write).

It is done on the client, with one extra `find` with `$in` on the referenced model for each populated path, and the join in memory. The server's `$lookup` could do it in one request, but it gives arrays to unwind, runs below the model so the referenced model's computed fields and decoding would be lost, and would need a pipeline for each path and for each combination with `select()`.

- Without `select` a populated document has every field of the referenced model, a password hash too, so give one in routes that send it out. `_id` is always kept (a projection can't leave it out, the join needs it). With `select` the referenced model's computed fields are left out, as with `select()` on a query. `select` goes with `.populate(path, { select })`, one path at a time: `findOne` and `findById` take only paths in `populate`, so use `find(...).populate(...).first()` there. A path populated twice uses the last `select`. To keep a field of the referenced model out, mark it [`.hidden()`](#hidden-fields).
- A missing document gives `null`, and in an array every element does, so the places stay the same. An absent or `null` field is left as it is, and a path with no ids sends no request.
- The referenced model is read through its own model, so its computed fields are in the populated documents. It uses its own database: the default client, or the `db` it was made with. If it has none you get a `NotConnectedError` that names the path and the model. `bind()` on the model that populates does not change this.
- Computed fields of the model that populates are worked out from the stored document, so they see the ids, never the populated documents (the types of the functions say `ObjectId` as well). They are in the populated result as always.
- A dotted path populates inside a populated document: `Post.find().populate("author.org")` gives `author` as a document with its `org` a document too, and it works the same in `findOne` and `findById` and down several levels (`"post.author.org"`). The path before the dot is populated as well, and an array on the way is walked element by element. It costs one more `find` for each level. The paths are checked against each model up front, in the types and at runtime. `select` goes with a top-level path: a `select` of the author that leaves `org` out leaves it unpopulated.
- `select()` works in either order. Populated paths that the projection keeps are populated, and a path it leaves out stays out, so nothing is looked up for it.
- The same referenced document is one object in every result that points at it, so don't change it in place. Pass an id, not a populated document, back to `create` or `replaceOne`: a document is refused like any wrong type.
- Call `.ref()` first: `t.objectId().ref(User).optional()`. The model has to be defined before the schema that refers to it.

## Indexes

Fields marked `.unique()` or `.index()` declare indexes, and `schema.index()` declares compound ones. The server has no index directions, so the value for each path is `1`, and any other value is a type error and throws at runtime:

```ts
import { model, schema, t } from "ferrite-db";

const Booking = model(
	"bookings",
	schema({
		room: t.string(),
		day: t.string(),
		guest: t.string().index(),
		email: t.string().unique(),
	}).index({ room: 1, day: 1 }, { unique: true }),
);

Booking.indexes();                              // what the schema declares, nothing is sent
await Booking.syncIndexes({ dryRun: true });    // the plan, nothing is changed
await Booking.syncIndexes();                    // makes them exist
```

Nothing builds an index on its own: not `connect()`, not `model()`, not the first write. Building an index on a big collection takes time and holds the server's lock, and that should not happen as a side effect of starting an app. So a unique index only protects you after `syncIndexes()` has run once. Call it from a deploy or setup script, or at startup if you accept the cost.

`syncIndexes()` returns `{ created, dropped, unchanged, extra, conflicts }`, each a list of `{ fields, unique }`:

- `extra` are indexes on the server that the schema does not declare. They are left alone.
- `conflicts` are declared with another `unique` than the server has. An index cannot change that, so they are left alone too.
- `syncIndexes({ drop: true })` drops the extra indexes and recreates the conflicting ones.
- A unique index that is violated by existing data fails to build, with the server's error.

A unique index refuses a duplicate with `DuplicateKeyError`, in `create()`, updates and upserts.

## Aggregate

```ts
const rows = await Order.aggregate<{ _id: string; total: number }>([
	{ $match: { status: "paid" } },
	{ $group: { _id: "$customer", total: { $sum: "$amount" } } },
	{ $sort: { total: -1 } },
]);
```

The server runs `$match`, `$project`, `$addFields`, `$set`, `$unset`, `$sort`, `$skip`, `$limit`, `$count`, `$group`, `$unwind`, `$lookup`, `$replaceRoot`, `$replaceWith` and `$sortByCount`. The first stages are checked against the schema while they still see its documents, and `$match` is encoded like a filter. After `$project` or `$group` the rows are no longer documents of the schema, so the stages are loose and the rows come back as plain objects, typed by the type argument you give (or `Record<string, unknown>`). A float you write inside another expression is a plain number: wrap it as `float(1)` if it has to be a float.

## The untyped client

`ferrite-db/client` has the client alone, with no schemas. `db.collection()` gives a collection that takes and returns loose objects.

```ts
import { connect, float, ObjectId } from "ferrite-db/client";

const client = await connect("ferrite://127.0.0.1/shop");
const users = client.db().collection("users");

const { insertedId } = await users.insertOne({ name: "Ada", score: float(0), tags: [] });
await users.find({ name: "Ada" }).sort({ name: 1 }).limit(5);
await users.updateOne({ _id: insertedId }, { $inc: { score: float(1) } });
await users.createIndex(["name"], { unique: true });
console.log(await users.count(), await client.listDatabases());
```

It has the same commands as the models: `insertOne`, `insertMany`, `find`, `findOne`, `get`, `count`, `updateOne`, `updateMany`, `replaceOne`, `deleteOne`, `deleteMany`, `findOneAndUpdate`, `findOneAndDelete`, `distinct`, `aggregate`, `createIndex`, `dropIndex`, `listIndexes` and `drop`. On the client: `listDatabases()`, the user commands (`createUser`, `updateUser`, `dropUser`, `users`), and `command()` for any request of the wire format. On a database: `listCollections()`, `drop()` and `compact()`.

The untyped client does not know your fields, so numbers are what you give it: a plain `1` is an Int, and a float has to be written `float(1)` to be a float. With `tagFloats: true` floats also come back as `Float` instances (`.value`), so a value you read and write back keeps its type. `ObjectId`, `Float` and `float` are exported from both entry points. A model's `collection` getter gives the same untyped collection with the document type filled in, for a command the model has no method for.

## Errors

Every error from the package is a `FerriteError` with a string `code`.

| class | `code` | when |
|---|---|---|
| `ValidationError` | `validation` | the schema rejected a value. `issues` is `{ path, message }[]` |
| `DuplicateKeyError` | `duplicate_key`, `duplicate` | a unique index or an `_id` is taken |
| `UnauthorizedError` | `unauthorized` | not logged in, or the role is too low |
| `AuthenticationError` | `unauthorized` | the login failed (a subclass of the above) |
| `BadRequestError` | `bad_request` | the request was malformed, or a string is not an ObjectId (`findById("abc")`, `{ _id: "abc" }`, `new ObjectId("abc")`) |
| `InvalidError` | `invalid` | well formed but cannot be done |
| `LimitError` | `limit` | too large, too deep, too many connections, or a locked-out address |
| `StorageError` | `storage` | the server's disk or log |
| `NotConnectedError` | `not_connected` | a model was used before `connect()` and has no `db` |
| `ConfigError` | `config` | a bad connection string or option |
| `ConnectionError` | `connection` | could not connect: refused, reset, no route, a host that does not resolve, or `connectTimeout`. The socket error is the `cause` (`cause.code` is `ECONNREFUSED` and so on) |
| `ConnectionLostError` | `connection_lost` | the connection went while a request was in flight: a write may have happened |
| `TlsError` | `tls` | the TLS handshake or certificate failed. A refused or unreachable server is a `ConnectionError`, also with `tls=true` |
| `TimeoutError` | `timeout` | `timeout` ran out |
| `ProtocolError` | `protocol` | the server sent something the client could not read |

`ConnectionLostError` and `TlsError` extend `ConnectionError`. A server code the client does not know is a plain `FerriteError` with that `code`.

If the ESM and the CommonJS build of the package are both loaded (one dependency requires it and another imports it), there are two copies of every class. `err.code`, `isFerriteError(err)`, `isObjectId(value)` and `isFloat(value)` work across the copies, and the default client is shared. `instanceof` only works within one copy, so prefer `isFerriteError` or the `code` in code that may meet an error from the other.

```ts
import { DuplicateKeyError, FerriteError } from "ferrite-db";

try {
	await User.create({ name: "Ada", email: "ada@example.dev", tags: [] }); // unique, once syncIndexes() has run
} catch (error) {
	if (error instanceof DuplicateKeyError) { /* tell the user */ }
	else if (error instanceof FerriteError) console.error(error.code, error.message);
	else throw error;
}
```

## Working with two databases

A client holds one connection pool and can address any database. `model.bind(db)` gives the same model on another database, and `model(name, shape, { db })` fixes one when it is made:

```ts
import { connect, model, t } from "ferrite-db";

const client = await connect("ferrite://127.0.0.1"); // no database in the string

const Event = model("events", { kind: t.string() });
const staging = Event.bind(client.db("staging"));
const production = Event.bind(client.db("production"));

await staging.create({ kind: "signup" });
console.log(await production.count());
```

`Event` itself, unbound, uses the database in the connection string of the default client. If that string has none, or `bind()` is given a client without one, using the model throws `ConfigError` (no database name). Binding is also the way to use models in tests, with no global state. `{ collection: "name" }` in the model options sets a collection name other than the model's. See `examples/two-databases.ts`.

## Node and Bun

It is the same code on both: `node:net`, `node:tls` and `node:crypto` (for SCRAM), which Bun implements. TypeScript sources run directly on Bun (`bun examples/quickstart.ts`) and through `npx tsx` on Node. `test/bun` has a smoke test that runs the models on Bun. Node 20 or newer is required. There is no browser build, since the client needs TCP sockets.

## Compared with Mongoose

- **Plain objects.** Queries return plain objects, not document instances. No `.lean()`, no getters or setters, no `save()`. What comes back looks like what is stored.
- **Types come from the schema.** `Infer<typeof User>` is the document, and filters, updates, sorts and projections are checked against it. There is no codegen and no separate interface.
- **Indexes are explicit.** Nothing builds an index until you call `syncIndexes()`, and it can show its plan first. There is no `autoIndex`.
- **No buffering.** Using a model before there is a connection is an error that says so, not a command that waits.
- **Int and float are different types** (`t.int()`, `t.float()`, `t.bigint()`), as they are in the database, instead of one `Number`.
- **Typed errors.** Each server error is a class with a `code`.
- **Reads are not validated.** The schema checks what you write, and the server is the source of truth for what is stored.

## Limits

This is `0.5.0`. What it does not do yet:

- No plugins or change streams. `$lookup` in `aggregate` is the way to join.
- `$mul` is checked for the field's type, but `.min()` and `.max()` of the field are not enforced on its result (they are for `$inc`, see Updates).
- `Infer` gives `number` for both int and float fields, so a fractional `$inc` on an int field is a runtime `ValidationError` and not a type error.
- Stages of an aggregate after the first reshaping one are not typed, and a `$[name]` path is only typed for the names in `arrayFilters`.
- A lost connection fails the requests in flight and is not retried.
- No browser build.

## Development

```sh
npm install
npm run typecheck
npm test            # tsc --noEmit, then vitest against a real ferrite_db binary
npm run build       # ESM and CJS with declarations, into dist
bun test test/bun   # the same code on Bun
npm run test:dual   # builds, then loads the ESM and CommonJS builds in one process
```

`npm test` starts a server of its own on a free port for each test file, so it needs a built `ferrite_db` binary: set `FERRITE_BIN` to its path (`target/release/ferrite_db` in a release build of the server repository). Without it the tests look in a fixed path on the author's machine. `FERRITE_FORMAT=binary npm test` runs the connections of the whole suite over the binary wire, and `test/dual-format.test.ts` compares the two formats call by call. `npm run typecheck` also checks the files in `examples/`. They import `ferrite-db`, which resolves to `dist` when run, so run `npm run build` first.

## License

MIT
