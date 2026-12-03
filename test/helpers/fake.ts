import net from "node:net";

// A server that is not ferrite, which answers as the test says.
export class FakeServer {
	sockets = new Set<net.Socket>();
	private readonly server: net.Server;

	// `onLine` gets each request line, and the socket to write the reply to
	constructor(onLine: (line: string, socket: net.Socket, count: number) => void) {
		let count = 0;
		this.server = net.createServer((socket) => {
			this.sockets.add(socket);
			socket.on("close", () => this.sockets.delete(socket));
			socket.on("error", () => undefined);
			let buffer = "";
			socket.on("data", (chunk) => {
				buffer += chunk.toString();
				let at: number;
				while ((at = buffer.indexOf("\n")) >= 0) {
					const line = buffer.slice(0, at);
					buffer = buffer.slice(at + 1);
					onLine(line, socket, count++);
				}
			});
		});
	}

	async start(): Promise<number> {
		await new Promise<void>((resolve) => this.server.listen(0, "127.0.0.1", resolve));
		return (this.server.address() as net.AddressInfo).port;
	}

	async stop(): Promise<void> {
		for (const socket of this.sockets) {
			socket.destroy();
		}
		await new Promise((resolve) => this.server.close(resolve));
	}
}
