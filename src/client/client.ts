import { ConfigError } from "./errors.js";
import { Database } from "./database.js";
import type { Reply } from "./connection.js";
import { resolveOptions, type ConnectOptions, type Settings } from "./options.js";
import { Pool } from "./pool.js";
import type { Grant, Role } from "./types.js";

// Kept on globalThis, so the ESM and the CommonJS copy of the package share it
const DEFAULT = Symbol.for("ferrite-db.defaultClient");
const slot = globalThis as { [DEFAULT]?: Client | undefined };

// The client models use when they have no `db`: the first one connect() made that is still open
export function getDefaultClient(): Client | undefined {
	const client = slot[DEFAULT];
	return client?.closed ? undefined : client;
}

export interface UserSpec {
	user: string;
	password?: string;
	// a list of {db, role}, where db "*" is every database. `role` alone is one grant on all of them
	grants?: Grant[];
	role?: Role;
}

export interface UserInfo {
	name: string;
	grants: Grant[];
}

export class Client {
	private readonly pool: Pool;
	private readonly database: string | undefined;

	/** @internal use connect() */
	constructor(pool: Pool, settings: Settings) {
		this.pool = pool;
		this.database = settings.database;
	}

	get closed(): boolean {
		return this.pool.closed;
	}

	// the database of the connection string when there is no name
	db(name = this.database): Database {
		if (name === undefined) {
			throw new ConfigError("no database name, and the connection string has none");
		}
		return new Database(this, name);
	}

	async listDatabases(): Promise<string[]> {
		const reply = await this.command({ cmd: "listDatabases" });
		return reply.databases as string[];
	}

	// Creating and changing users takes an admin on all databases. The password crosses the connection, so use TLS.
	async createUser(spec: UserSpec & { password: string }): Promise<void> {
		await this.command({ cmd: "createUser", ...spec });
	}

	async updateUser(spec: UserSpec): Promise<void> {
		await this.command({ cmd: "updateUser", ...spec });
	}

	async dropUser(user: string): Promise<void> {
		await this.command({ cmd: "dropUser", user });
	}

	async users(): Promise<UserInfo[]> {
		const reply = await this.command({ cmd: "users" });
		return reply.users as UserInfo[];
	}

	// any request of the wire format, with no `db` unless it has one
	command(request: Record<string, unknown>, options: { timeout?: number } = {}): Promise<Reply> {
		return this.pool.request(request, options.timeout);
	}

	// lets the requests in flight finish and closes the connections. Requests that wait are refused
	close(): Promise<void> {
		if (slot[DEFAULT] === this) {
			slot[DEFAULT] = undefined;
		}
		return this.pool.close();
	}
}

// Connects with a ferrite:// string or options, and fails here if the server can't be reached or the login is wrong.
export async function connect(uriOrOptions: string | ConnectOptions, extra?: ConnectOptions): Promise<Client> {
	const settings = resolveOptions(uriOrOptions, extra);
	if (settings.format === "binary") {
		throw new ConfigError("the binary wire is not supported yet, use format=json");
	}
	const pool = new Pool(settings);
	await pool.start();
	const client = new Client(pool, settings);
	if (settings.setDefault && getDefaultClient() === undefined) {
		slot[DEFAULT] = client;
	}
	return client;
}
