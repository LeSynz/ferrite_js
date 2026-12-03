import { describe, expect, expectTypeOf, it, vi } from "vitest";
import { ModelQuery, Query } from "../../src/index.js";
import type { QuerySource } from "../../src/model/query.js";

function source(result: () => unknown[]) {
	const find = vi.fn(async () => result());
	const count = vi.fn(async () => 0);
	return { find, count } satisfies QuerySource;
}

describe("a query as a promise", () => {
	it("catch, finally and exec send the find once", async () => {
		const sent = source(() => [{ a: 1 }]);
		const query = new ModelQuery<{ a: number }>(sent, { filter: {} });
		expect(await query.exec()).toEqual([{ a: 1 }]);
		expect(await query.catch(() => [])).toEqual([{ a: 1 }]);
		const done = vi.fn();
		expect(await query.finally(done)).toEqual([{ a: 1 }]);
		expect(done).toHaveBeenCalledOnce();
		expect(sent.find).toHaveBeenCalledTimes(3);
	});

	it("catch gets the error, and finally passes it on", async () => {
		const query = new ModelQuery(source(() => {
			throw new Error("gone");
		}), { filter: {} });
		expect(await query.catch((error) => (error as Error).message)).toBe("gone");
		const done = vi.fn();
		await expect(query.finally(done)).rejects.toThrow("gone");
		expect(done).toHaveBeenCalledOnce();
		await expect(query.exec()).rejects.toThrow("gone");
	});

	it("Promise.all, await and Promise.resolve run it once each", async () => {
		const sent = source(() => [1]);
		const query = new ModelQuery<number>(sent, { filter: {} });
		expect(await Promise.all([query, query.exec()])).toEqual([[1], [1]]);
		expect(sent.find).toHaveBeenCalledTimes(2);
		expect(await Promise.resolve(query)).toEqual([1]);
		expect(sent.find).toHaveBeenCalledTimes(3);
	});

	it("the client query has the same methods", async () => {
		const run = vi.fn(async () => [{ a: 1 }]);
		const query = new Query<{ a: number }>(run, async () => 0, {}, {});
		expect(await query.exec()).toEqual([{ a: 1 }]);
		expect(await query.catch(() => [])).toEqual([{ a: 1 }]);
		expect(await query.finally(() => undefined)).toEqual([{ a: 1 }]);
		expect(run).toHaveBeenCalledTimes(3);
	});

	it("has a type that fits Promise", () => {
		const check = (model: ModelQuery<{ a: number }>, client: Query<{ a: number }>) => {
			const wanted = (promise: Promise<unknown>) => promise;
			wanted(model);
			wanted(client);
			const typed: Promise<{ a: number }[]> = model;
			expectTypeOf(typed).toEqualTypeOf<Promise<{ a: number }[]>>();
			expectTypeOf(model.exec()).toEqualTypeOf<Promise<{ a: number }[]>>();
			expectTypeOf(client.exec()).toEqualTypeOf<Promise<{ a: number }[]>>();
		};
		expect(check).toBeTypeOf("function");
	});
});
