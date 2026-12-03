import { spawn, type ChildProcess } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import net from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";

const DEFAULT_BIN = "/home/dylan/Desktop/Development/Rust/ferrite_db/target/release/ferrite_db";

export const TOKEN = "a token that is long enough";

// A free port is only free until someone else takes it, so one server starts at a time in this
// process, and a start that loses the race to another process (a test file in another worker)
// tries again with a new port.
let starting: Promise<unknown> = Promise.resolve();

async function freePort(): Promise<number> {
	return new Promise((resolve, reject) => {
		const probe = net.createServer();
		probe.once("error", reject);
		probe.listen(0, "127.0.0.1", () => {
			const { port } = probe.address() as net.AddressInfo;
			probe.close(() => resolve(port));
		});
	});
}

export interface ServerOptions {
	env?: Record<string, string>;
	// other arguments after the address, like "group"
	args?: string[];
}

export class TestServer {
	private child: ChildProcess | undefined;

	private constructor(
		readonly dir: string,
		readonly port: number,
		private readonly options: ServerOptions,
	) {}

	static async start(options: ServerOptions = {}): Promise<TestServer> {
		const run = starting.then(async () => {
			const dir = mkdtempSync(path.join(tmpdir(), "ferrite_js_test_"));
			for (let attempt = 0; ; attempt++) {
				const server = new TestServer(dir, await freePort(), options);
				try {
					await server.spawn();
					return server;
				} catch (error) {
					if (attempt >= 5) {
						rmSync(dir, { recursive: true, force: true });
						throw error;
					}
				}
			}
		});
		starting = run.catch(() => undefined);
		return run;
	}

	private spawn(): Promise<void> {
		const bin = process.env.FERRITE_BIN ?? DEFAULT_BIN;
		const child = spawn(bin, [`127.0.0.1:${this.port}`, ...(this.options.args ?? [])], {
			cwd: this.dir,
			env: { ...process.env, FERRITE_DATA: path.join(this.dir, "data"), ...this.options.env },
			stdio: ["ignore", "pipe", "pipe"],
		});
		this.child = child;
		return new Promise((resolve, reject) => {
			let output = "";
			const timer = setTimeout(() => {
				child.kill("SIGKILL");
				reject(new Error(`the server did not start: ${output}`));
			}, 10_000);
			const onData = (chunk: Buffer) => {
				output += chunk.toString();
				if (output.includes("listening on")) {
					clearTimeout(timer);
					child.stdout!.off("data", onData);
					child.stderr!.off("data", onData);
					// keep reading so a full pipe never blocks the server
					child.stdout!.resume();
					child.stderr!.resume();
					resolve();
				}
			};
			child.stdout!.on("data", onData);
			child.stderr!.on("data", onData);
			child.once("error", reject);
			child.once("exit", (code) => {
				clearTimeout(timer);
				reject(new Error(`the server exited with ${code}: ${output}`));
			});
		});
	}

	uri(pathAndQuery = ""): string {
		let text = `ferrite://127.0.0.1:${this.port}${pathAndQuery}`;
		if (process.env.FERRITE_FORMAT === "binary") {
			text += (text.includes("?") ? "&" : text.endsWith(`${this.port}`) ? "/?" : "?") + "format=binary";
		}
		return text;
	}

	// kill -9, so nothing is flushed or closed politely
	async kill(): Promise<void> {
		const child = this.child;
		if (child === undefined || child.exitCode !== null || child.signalCode !== null) {
			return;
		}
		const exited = new Promise((resolve) => child.once("exit", resolve));
		child.kill("SIGKILL");
		await exited;
	}

	// the same port and data directory
	async restart(): Promise<void> {
		await this.kill();
		await this.spawn();
	}

	async stop(): Promise<void> {
		await this.kill();
		rmSync(this.dir, { recursive: true, force: true });
	}
}
