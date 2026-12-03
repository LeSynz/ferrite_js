import net from "node:net";

// A TCP proxy that watches the lines that pass: how many connections there were, and how many
// requests were on the wire at once on each of them.
export class Proxy {
	connections = 0;
	open = 0;
	maxOpen = 0;
	// the most requests without a reply that any one connection had
	maxOutstanding = 0;
	// bytes the clients sent, and the login attempts among them
	received = 0;
	logins = 0;
	private readonly server: net.Server;
	private readonly sockets = new Set<net.Socket>();

	private constructor(target: number) {
		this.server = net.createServer((client) => {
			this.connections++;
			this.open++;
			this.maxOpen = Math.max(this.maxOpen, this.open);
			let outstanding = 0;
			const upstream = net.connect(target, "127.0.0.1");
			this.sockets.add(client).add(upstream);
			client.on("data", (chunk: Buffer) => {
				this.received += chunk.length;
				if (chunk.length < 4096 && chunk.includes('"scramStart"')) {
					this.logins++;
				}
				outstanding += chunk.filter((byte) => byte === 10).length;
				this.maxOutstanding = Math.max(this.maxOutstanding, outstanding);
				upstream.write(chunk);
			});
			upstream.on("data", (chunk: Buffer) => {
				outstanding -= chunk.filter((byte) => byte === 10).length;
				client.write(chunk);
			});
			let counted = false;
			const done = () => {
				if (!counted) {
					counted = true;
					this.open--;
				}
				client.destroy();
				upstream.destroy();
			};
			client.on("close", done);
			upstream.on("close", done);
			client.on("error", () => undefined);
			upstream.on("error", () => undefined);
		});
	}

	static async start(target: number): Promise<Proxy> {
		const proxy = new Proxy(target);
		await new Promise<void>((resolve) => proxy.server.listen(0, "127.0.0.1", resolve));
		return proxy;
	}

	get port(): number {
		return (this.server.address() as net.AddressInfo).port;
	}

	async stop(): Promise<void> {
		for (const socket of this.sockets) {
			socket.destroy();
		}
		await new Promise((resolve) => this.server.close(resolve));
	}
}
