import { Connection, frame, type Job, type Reply } from "./connection.js";
import { AuthenticationError, ConnectionError, LimitError, TimeoutError } from "./errors.js";
import { MAX_REQUEST, type Settings } from "./options.js";

const FIRST_BACKOFF = 100;
const MAX_BACKOFF = 2000;

// The connections, and the requests that wait for room on one. A request goes to the connection with
// the fewest in flight, up to `pipeline` on each, and the rest wait here in order.
export class Pool {
	private readonly connections = new Set<Connection>();
	private waiting: Job[] = [];
	private failures = 0;
	private nextTry = 0;
	// A login that was refused on a reconnect is not tried again: the server locks an address out after
	// five wrong ones. Every request fails with it until the client is closed.
	private refused: AuthenticationError | undefined;
	private closing: Promise<void> | undefined;
	closed = false;

	constructor(private readonly settings: Settings) {}

	// the first connection, so that a wrong address or password is an error of connect()
	async start(): Promise<void> {
		await this.open(false);
	}

	request(message: unknown, timeout = this.settings.timeout): Promise<Reply> {
		return new Promise((resolve, reject) => {
			if (this.closed) {
				reject(new ConnectionError("the client is closed"));
				return;
			}
			if (this.refused !== undefined && this.connections.size === 0) {
				reject(this.refused);
				return;
			}
			const data = frame(message, this.settings.format);
			// the server hangs up on a longer one, which would fail the requests next to it
			if ((typeof data === "string" ? Buffer.byteLength(data) : data.length - 4) > MAX_REQUEST) {
				reject(new LimitError("limit", `the request is longer than the server takes (${MAX_REQUEST >> 20} MiB)`));
				return;
			}
			const job: Job = { data, resolve, reject };
			if (timeout > 0) {
				job.timer = setTimeout(() => this.timedOut(job, timeout), timeout);
			}
			this.waiting.push(job);
			this.drain();
		});
	}

	// every call gets the same promise
	close(): Promise<void> {
		this.closed = true;
		this.closing ??= this.shutdown();
		return this.closing;
	}

	private async shutdown(): Promise<void> {
		const jobs = this.waiting;
		this.waiting = [];
		for (const job of jobs) {
			clearTimeout(job.timer);
			job.reject(new ConnectionError("the client was closed before the request was sent"));
		}
		await Promise.all([...this.connections].map((connection) => connection.close()));
	}

	private drain(): void {
		while (this.waiting.length > 0) {
			const connection = this.pick();
			if (connection === undefined) {
				break;
			}
			// the others are busy and there is room for more of them: have one ready for the next request
			if (connection.inFlight > 0 && this.connecting() === 0 && this.canOpen()) {
				this.open(true);
			}
			connection.write(this.waiting.shift()!);
		}
		// what waits is more than the connections that are on their way will take. While none is up yet
		// the one that is on its way goes first, so a login that fails is not tried by all of them at once
		if (this.waiting.length > this.connecting() * this.settings.pipeline && this.canOpen() && (this.connecting() === 0 || this.ready())) {
			this.open(true);
		}
		if (this.waiting.length > 0 && this.refused !== undefined && this.connections.size === 0) {
			this.failWaiting(this.refused);
		}
	}

	private canOpen(): boolean {
		return this.refused === undefined && this.connections.size < this.settings.poolSize;
	}

	private ready(): boolean {
		for (const connection of this.connections) {
			if (connection.ready && !connection.closing) {
				return true;
			}
		}
		return false;
	}

	private failWaiting(error: unknown): void {
		const jobs = this.waiting;
		this.waiting = [];
		for (const job of jobs) {
			clearTimeout(job.timer);
			job.reject(error);
		}
	}

	private connecting(): number {
		let count = 0;
		for (const connection of this.connections) {
			if (!connection.ready && !connection.closing) {
				count++;
			}
		}
		return count;
	}

	private pick(): Connection | undefined {
		let best: Connection | undefined;
		for (const connection of this.connections) {
			if (!connection.ready || connection.closing || connection.inFlight >= this.settings.pipeline) {
				continue;
			}
			if (best === undefined || connection.inFlight < best.inFlight) {
				best = connection;
			}
		}
		return best;
	}

	private open(background: boolean): Promise<void> {
		const connection = new Connection(
			this.settings,
			() => this.drain(),
			(gone) => {
				this.connections.delete(gone);
				if (this.waiting.length > 0 && !this.closed) {
					this.drain();
				}
			},
		);
		this.connections.add(connection);
		const attempt = async () => {
			const wait = this.nextTry - Date.now();
			if (background && wait > 0) {
				await new Promise((resolve) => setTimeout(resolve, wait));
			}
			await connection.open();
			this.failures = 0;
		};
		const done = attempt().then(
			() => this.drain(),
			(error) => {
				this.connections.delete(connection);
				this.failures++;
				this.nextTry = Date.now() + Math.min(FIRST_BACKOFF * 2 ** (this.failures - 1), MAX_BACKOFF);
				if (!background) {
					throw error;
				}
				if (error instanceof AuthenticationError) {
					this.refused = error;
				}
				// nobody else can serve the requests that are waiting
				if (this.connections.size === 0) {
					this.failWaiting(error);
				}
			},
		);
		return done;
	}

	private timedOut(job: Job, timeout: number): void {
		const error = new TimeoutError(`the request got no reply within ${timeout} ms`);
		if (job.connection !== undefined) {
			job.connection.abort(job, error);
			return;
		}
		const at = this.waiting.indexOf(job);
		if (at >= 0) {
			this.waiting.splice(at, 1);
		}
		job.reject(error);
	}
}
