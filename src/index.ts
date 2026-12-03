// The loose Filter, Update, Projection, Sort and Pipeline of the client are left out here: the models'
// are checked against the schema. They are still in ferrite-db/client.
export {
	Client,
	Collection,
	connect,
	Database,
	getDefaultClient,
	Query,
	type ConnectOptions,
	type DeleteResult,
	type Document,
	type FindOneAndUpdateOptions,
	type FindOptions,
	type Grant,
	type InsertManyResult,
	type InsertOneResult,
	type NewDocument,
	type Reply,
	type Role,
	type UpdateOptions,
	type UpdateResult,
	type UserInfo,
	type UserSpec,
} from "./client/index.js";
export * from "./client/errors.js";
export * from "./client/values.js";
export * from "./schema/index.js";
export * from "./model/index.js";
