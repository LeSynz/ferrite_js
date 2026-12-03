import { readFile } from "node:fs/promises";
import net from "node:net";
import tls from "node:tls";
import { decode, encode, MAGIC } from "./binary.js";
import { parse, serialize } from "./codec.js";
import {
	AuthenticationError,
	ConnectionError,
	ConnectionLostError,
	FerriteError,
	ProtocolError,
	TimeoutError,
	TlsError,
	serverError,
} from "./errors.js";
import type { Settings } from "./options.js";
import { Scram } from "./scram.js";

export type Reply = Record<string, unknown> & { ok: true };

// a request as it is written: a line of JSON, or a length and a document
export function frame(message: unknown, format: Settings["format"]): string | Buffer {
	return format === "binary" ? encode(message) : serialize(message) + "\n";
}

// a request on its way: waiting in the pool, or written and waiting for its reply
export interface Job {
	data: string | Buffer;
	resolve: (reply: Reply) => void;
	reject: (error: unknown) => void;
	timer?: NodeJS.Timeout;
	connection?: Connection;
	// timed out: it keeps its place until its reply comes, which is read and thrown away
	abandoned?: boolean;
}

// One connection. The protocol has no request ids, so a reply belongs to the oldest request
// that was written and has no reply yet.
export class Connection {
	ready = false;
	closing = false;
	dead = false;
	private opened = false;
	private socket: net.Socket | undefined;
	private pending: Job[] = [];
	private chunks: Buffer[] = [];
	private size = 0;
	// binary: the size of the frame that is being read, with its length, once the length has arrived
	private need = 0;
	private idleTimer: NodeJS.Timeout | undefined;
	private socketError: Error | undefined;
	// the TCP connection is up, so a failure after it can be the TLS handshake's
	private reached = false;
	private expired = false;
	private drained: (() => void) | undefined;
	private closed: (() => void) | undefined;
	private shutdown: Promise<void> | undefined;
	// how many of `pending` timed out: closing doesn't wait for their replies
	private abandoned = 0;

	constructor(
		private readonly settings: Settings,
		private readonly onFree: () => void,
		private readonly onGone: (connection: Connection) => void,
	) {}

	get inFlight(): number {
		return this.pending.length;
	}

	// connects, logs in and selects the database, within `connectTimeout`
	async open(): Promise<void> {
		const { connectTimeout } = this.settings;
		if (this.dead) {
			throw new ConnectionError("the client was closed while it was connecting");
		}
		const timer = connectTimeout > 0 ? setTimeout(() => this.expire(), connectTimeout) : undefined;
		try {
			await this.connect();
			if (this.settings.format === "binary") {
				this.socket!.write(MAGIC);
			}
			await this.login();
			if (this.settings.database !== undefined) {
				await this.exchange({ cmd: "use", db: this.settings.database });
			}
		} catch (error) {
			const failure = error instanceof ConnectionLostError ? new ConnectionError(error.message, { cause: error }) : error;
			this.die(failure);
			throw failure;
		} finally {
			clearTimeout(timer);
		}
		this.opened = true;
		this.ready = true;
		this.rest();
	}

	// Writes a request that the pool found room for. A job never reaches a connection that is not ready.
	write(job: Job): void {
		clearTimeout(this.idleTimer);
		job.connection = this;
		this.pending.push(job);
		this.socket!.ref();
		this.socket!.write(job.data);
	}

	// The request timed out. The server still answers it, and the replies come in order, so it keeps its
	// place in the line and its reply is dropped: the requests around it are not touched.
	abort(job: Job, error: unknown): void {
		job.abandoned = true;
		this.abandoned++;
		job.reject(error);
		if (this.pending.length === this.abandoned) {
			this.rest();
		}
	}

	// lets what is in flight finish, then closes. Every call gets the same promise
	close(): Promise<void> {
		this.closing = true;
		this.shutdown ??= this.finish();
		return this.shutdown;
	}

	private async finish(): Promise<void> {
		if (this.dead) {
			return;
		}
		if (this.pending.length > this.abandoned) {
			await new Promise<void>((resolve) => (this.drained = resolve));
		}
		if (this.dead) {
			return;
		}
		if (this.socket === undefined) {
			this.die(new ConnectionError("closed before it connected"));
			return;
		}
		const closed = new Promise<void>((resolve) => (this.closed = resolve));
		const fallback = setTimeout(() => this.die(new ConnectionError("closed")), 1000);
		this.socket!.end();
		await closed;
		clearTimeout(fallback);
	}

	private expire(): void {
		this.expired = true;
		this.socket?.destroy();
		this.die(new ConnectionError(`could not connect within ${this.settings.connectTimeout} ms`));
	}

	private async connect(): Promise<void> {
		const { host, port, tls: secure } = this.settings;
		let socket: net.Socket;
		if (secure) {
			const options = await this.tlsOptions();
			if (this.dead) {
				throw new ConnectionError("the connection was closed while it was opening");
			}
			socket = tls.connect(options);
		} else {
			socket = net.connect({ host, port });
		}
		this.socket = socket;
		socket.setNoDelay(true);
		if (this.settings.keepAlive > 0) {
			socket.setKeepAlive(true, this.settings.keepAlive);
		}
		socket.once("connect", () => {
			this.reached = true;
		});
		socket.on("data", (chunk: Buffer) => this.onData(chunk));
		socket.on("error", (error) => {
			this.socketError = error;
		});
		socket.on("close", () => this.onClose());

		await new Promise<void>((resolve, reject) => {
			const failed = () => reject(this.connectError());
			socket.once(secure ? "secureConnect" : "connect", () => {
				socket.off("close", failed);
				socket.off("error", failed);
				resolve();
			});
			socket.once("close", failed);
			socket.once("error", failed);
		});
	}

	private async tlsOptions(): Promise<tls.ConnectionOptions> {
		const { host, port, caFile, certFile, keyFile, tlsInsecure } = this.settings;
		const options: tls.ConnectionOptions = { host, port, minVersion: "TLSv1.3", rejectUnauthorized: !tlsInsecure };
		// a host name goes to the server as SNI, an address does not (and node warns about it)
		if (!net.isIP(host)) {
			options.servername = host;
		}
		try {
			if (caFile !== undefined) {
				options.ca = await readFile(caFile);
			}
			if (certFile !== undefined && keyFile !== undefined) {
				options.cert = await readFile(certFile);
				options.key = await readFile(keyFile);
			}
		} catch (error) {
			throw new ConnectionError(`can't read the TLS file: ${(error as Error).message}`, { cause: error });
		}
		return options;
	}

	private connectError(): ConnectionError {
		const { host, port, tls: secure } = this.settings;
		const cause = this.socketError;
		const where = `${host}:${port}`;
		if (this.expired) {
			return new ConnectionError(`could not connect to ${where} within ${this.settings.connectTimeout} ms`);
		}
		const code = (cause as NodeJS.ErrnoException | undefined)?.code ?? "";
		// a socket error (refused, no route, a name that does not resolve) is not the handshake's
		const plain = /^E(?!RR_)[A-Z_]+$/.test(code) && code !== "ECONNRESET";
		if (secure && this.reached && !plain) {
			if (cause === undefined || code === "ECONNRESET" || /disconnected before secure TLS|wrong version number/.test(cause.message)) {
				return new TlsError(
					`the server at ${where} did not answer the TLS handshake, it may not use TLS (try without tls=true)`,
					{ cause },
				);
			}
			return new TlsError(`TLS to ${where} failed: ${cause.message}`, { cause });
		}
		return new ConnectionError(`can't connect to ${where}: ${cause?.message || code || "the connection closed"}`, { cause });
	}

	private async login(): Promise<void> {
		const { auth } = this.settings;
		try {
			if (auth.kind === "token") {
				await this.exchange({ cmd: "auth", token: auth.token });
			} else if (auth.kind === "password") {
				const scram = new Scram(auth.user, auth.password);
				const first = await this.exchange({ cmd: "scramStart", payload: scram.first() });
				const last = await scram.final(String(first.payload));
				const done = await this.exchange({ cmd: "scramFinish", payload: last });
				scram.verify(String(done.payload));
			}
		} catch (error) {
			if (error instanceof FerriteError && error.code === "unauthorized" && !(error instanceof AuthenticationError)) {
				throw new AuthenticationError(error.code, error.message, { cause: error });
			}
			throw error;
		}
	}

	// one request and its reply, on a connection that is not in the pool yet
	private exchange(message: unknown): Promise<Reply> {
		return new Promise((resolve, reject) => {
			this.write({ data: frame(message, this.settings.format), resolve, reject });
		});
	}

	private onData(chunk: Buffer): void {
		if (!this.settings.tls && this.pending.length > 0 && !this.ready && chunk[0] === 0x15 && chunk[1] === 0x03) {
			this.die(new ConnectionError("the server wants TLS, add tls=true to the connection string"));
			return;
		}
		if (this.settings.format === "binary") {
			this.onFrames(chunk);
			return;
		}
		let start = 0;
		for (;;) {
			const end = chunk.indexOf(10, start);
			if (end < 0) {
				const rest = chunk.length - start;
				if (rest > 0) {
					this.chunks.push(start === 0 ? chunk : chunk.subarray(start));
					this.size += rest;
					if (this.size > this.settings.maxLine) {
						this.die(new ProtocolError(`a reply is longer than maxLine (${this.settings.maxLine} bytes)`));
					}
				}
				return;
			}
			let text: string;
			if (this.chunks.length === 0) {
				text = chunk.toString("utf8", start, end);
			} else {
				this.chunks.push(chunk.subarray(start, end));
				text = Buffer.concat(this.chunks).toString("utf8");
				this.chunks = [];
				this.size = 0;
			}
			if (text.length > 0) {
				this.onReply(text);
			}
			if (this.dead) {
				return;
			}
			start = end + 1;
		}
	}

	// frames are cut out of the buffer without copying, and a partial one waits for the rest of its bytes
	private onFrames(chunk: Buffer): void {
		this.chunks.push(chunk);
		this.size += chunk.length;
		for (;;) {
			if (this.need === 0) {
				if (this.size < 4) {
					return;
				}
				if (this.chunks[0]!.length < 4) {
					this.chunks = [Buffer.concat(this.chunks, this.size)];
				}
				const length = this.chunks[0]!.readUInt32LE(0);
				if (length > this.settings.maxLine) {
					this.die(new ProtocolError(`a reply is longer than maxLine (${this.settings.maxLine} bytes)`));
					return;
				}
				this.need = 4 + length;
			}
			if (this.size < this.need) {
				return;
			}
			const all = this.chunks.length === 1 ? this.chunks[0]! : Buffer.concat(this.chunks, this.size);
			const rest = all.subarray(this.need);
			const body = all.subarray(4, this.need);
			this.chunks = rest.length > 0 ? [rest] : [];
			this.size = rest.length;
			this.need = 0;
			this.onReply(body);
			if (this.dead) {
				return;
			}
		}
	}

	private onReply(raw: string | Buffer): void {
		const job = this.pending.shift();
		if (job === undefined) {
			const what = typeof raw === "string" ? `: ${raw.slice(0, 200)}` : "";
			this.die(new ConnectionLostError(`the server sent a reply nobody asked for${what}`));
			return;
		}
		clearTimeout(job.timer);
		if (job.abandoned) {
			this.abandoned--;
			this.freed();
			return;
		}

		let reply: unknown;
		try {
			reply = typeof raw === "string" ? parse(raw, this.settings.tagFloats) : decode(raw, this.settings.tagFloats);
		} catch (error) {
			job.reject(error);
			this.die(error);
			return;
		}
		const fields = reply as Record<string, unknown>;
		if (fields !== null && typeof fields === "object" && fields.ok === true) {
			job.resolve(fields as Reply);
		} else if (fields !== null && typeof fields === "object" && fields.ok === false) {
			job.reject(serverError(String(fields.code ?? "unknown"), String(fields.error ?? "")));
		} else {
			job.reject(new ProtocolError("the reply has no ok"));
			this.die(new ProtocolError("the reply has no ok"));
			return;
		}
		this.freed();
	}

	// a request is done, so there may be room for another
	private freed(): void {
		if (this.ready) {
			if (this.pending.length === 0) {
				this.rest();
			}
			this.onFree();
		}
	}

	// nothing in flight: don't hold the process open, and give up on the connection before the server does
	private rest(): void {
		this.drained?.();
		this.drained = undefined;
		if (!this.ready || this.dead) {
			return;
		}
		this.socket!.unref();
		if (this.settings.idleTimeout > 0) {
			this.idleTimer = setTimeout(() => {
				// only requests that timed out are left, and a peer that never answered may not answer a FIN either
				if (this.pending.length > 0) {
					this.die(new ConnectionLostError(`lost the connection to ${this.settings.host}:${this.settings.port}: it did not answer`));
					return;
				}
				this.closing = true;
				this.socket?.end();
			}, this.settings.idleTimeout);
			this.idleTimer.unref();
		}
	}

	private onClose(): void {
		let why = "the server closed the connection";
		if (this.socketError !== undefined) {
			why = this.socketError.message;
		}
		this.die(new ConnectionLostError(`lost the connection to ${this.settings.host}:${this.settings.port}: ${why}`, { cause: this.socketError }));
	}

	private die(error: unknown): void {
		if (this.dead) {
			return;
		}
		this.dead = true;
		this.ready = false;
		clearTimeout(this.idleTimer);
		this.socket?.destroy();
		const jobs = this.pending;
		this.pending = [];
		this.abandoned = 0;
		for (const job of jobs) {
			clearTimeout(job.timer);
			if (!job.abandoned) {
				job.reject(error);
			}
		}
		this.drained?.();
		this.closed?.();
		// a connection that never opened is the business of whoever is opening it
		if (this.opened) {
			this.onGone(this);
		}
	}
}
