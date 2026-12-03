// Loads the CommonJS and the ESM build in one process, as an app does when one dependency
// requires the package and another imports it, and checks that the two copies work together.
import assert from "node:assert/strict";
import net from "node:net";
import { createRequire } from "node:module";

const cjs = createRequire(import.meta.url)("../dist/index.cjs");
const esm = await import("../dist/index.js");

assert.notEqual(cjs.ObjectId, esm.ObjectId, "these should be two copies of the package");

const lines = [];
const server = net.createServer((socket) => {
	let buffer = "";
	socket.on("data", (chunk) => {
		buffer += chunk;
		for (let at; (at = buffer.indexOf("\n")) >= 0; buffer = buffer.slice(at + 1)) {
			lines.push(buffer.slice(0, at));
			socket.write('{"ok":true,"count":0,"deleted":0,"docs":[]}\n');
		}
	});
	socket.on("error", () => undefined);
});
await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
const { port } = server.address();

const hex = "0123456789abcdef01234567";
const client = await cjs.connect(`ferrite://127.0.0.1:${port}/shop`);
try {
	// the default client is shared, so a model from one copy finds the client of the other
	assert.equal(esm.getDefaultClient(), client);
	const Thing = esm.model("things", { name: esm.t.string() });

	// values of one copy go through the encoder of the other
	assert.equal(await Thing.count({ _id: new cjs.ObjectId(hex) }), 0);
	assert.match(lines.at(-1), new RegExp(`"_id":\\{"\\$oid":"${hex}"\\}`));
	await client.db().collection("things").deleteOne(new esm.ObjectId(hex));
	assert.match(lines.at(-1), new RegExp(`"id":\\{"\\$oid":"${hex}"\\}`));
	await client.db().collection("things").count({ score: new esm.Float(1) });
	assert.match(lines.at(-1), /"score":1\.0/);
	await esm.model("things", { n: esm.t.float() }, { db: client }).count({ n: 2 });
	assert.match(lines.at(-1), /"n":2\.0/);
	assert.equal(esm.t.objectId().parse(new cjs.ObjectId(hex)).hex, hex);
	assert.ok(esm.isObjectId(new cjs.ObjectId(hex)) && cjs.isObjectId(new esm.ObjectId(hex)));
	assert.ok(esm.isFloat(new cjs.Float(1)) && cjs.isFloat(new esm.Float(1)));
	assert.ok(!esm.isObjectId(new cjs.Float(1)) && !esm.isFloat({ value: 1 }));

	// instanceof stays within one copy, the code and the brand work across
	const error = new cjs.TimeoutError("late");
	assert.ok(!(error instanceof esm.FerriteError));
	assert.ok(error instanceof cjs.FerriteError);
	assert.equal(error.code, "timeout");
	assert.ok(esm.isFerriteError(error) && cjs.isFerriteError(new esm.ValidationError([])));
	assert.ok(!esm.isFerriteError(new Error("x")));

	// closing it in one copy clears it for the other
	await client.close();
	assert.equal(esm.getDefaultClient(), undefined);
	assert.equal(cjs.getDefaultClient(), undefined);
} finally {
	await client.close();
	server.close();
}
console.log("both copies work together");
