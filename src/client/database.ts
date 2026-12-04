import type { Client } from "./client.js";
import { Collection } from "./collection.js";
import type { Reply } from "./connection.js";
import type { Document } from "./types.js";
import type { ObjectId } from "./values.js";

// A handle on one database. It shares the connections of its client and names the database in
// every request, so any number of them can be in use at once.
export class Database {
	constructor(
		readonly client: Client,
		readonly name: string,
	) {}

	collection<T extends { _id: ObjectId } = Document>(name: string): Collection<T> {
		return new Collection<T>(this, name);
	}

	async listCollections(): Promise<string[]> {
		const reply = await this.run({ cmd: "listCollections" });
		return reply.collections as string[];
	}

	// deletes the database and its file, and says how many collections it had
	async drop(): Promise<number> {
		const reply = await this.run({ cmd: "dropDatabase" });
		return Number(reply.dropped);
	}

	async compact(): Promise<void> {
		await this.run({ cmd: "compact" });
	}

	run(request: Record<string, unknown>, timeout?: number): Promise<Reply> {
		return this.client.command({ ...request, db: this.name }, { timeout });
	}
}
