// tsup 9 wants the `typescript` compiler API, which TypeScript 7 doesn't have, so its declaration
// build gets the TypeScript 6 package. Drop this when tsup knows TypeScript 7.
const Module = require("node:module");
const resolve = Module._resolveFilename;
Module._resolveFilename = function (request, ...rest) {
	return resolve.call(this, request === "typescript" ? "@typescript/typescript6" : request, ...rest);
};
