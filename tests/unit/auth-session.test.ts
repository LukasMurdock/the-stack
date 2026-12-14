import assert from "node:assert/strict";
import { after, before, mock, test } from "node:test";
import {
	isRedirect,
	createRootRoute,
	createRoute,
	createRouter,
	createMemoryHistory,
} from "@tanstack/react-router";
import type { requireUser as RequireUser } from "../../src/react-app/auth";

let currentResponse = Response.json(
	{ message: "Session unavailable" },
	{ status: 503 }
);
let requireUser: typeof RequireUser;

before(async () => {
	// Better Auth captures fetch when its client is created. Mock the HTTP boundary
	// before importing the real client, rather than replacing its dynamic proxy.
	mock.method(globalThis, "fetch", async () => currentResponse.clone());
	({ requireUser } = await import("../../src/react-app/auth"));
});

after(() => {
	mock.restoreAll();
});

test("session failures propagate and signed-out redirects exclude URL secrets", async () => {
	currentResponse = Response.json(
		{ message: "Session unavailable" },
		{ status: 503 }
	);
	const root = createRootRoute();
	const routeTree = root.addChildren([
		createRoute({ getParentRoute: () => root, path: "/organizations" }),
	]);
	await assert.rejects(
		() =>
			requireUser({
				location: { publicHref: "/workspace/organizations" },
			}),
		/Session unavailable/
	);
	currentResponse = Response.json(null);

	for (const basepath of ["/app", "/workspace", "/"]) {
		const mount = basepath === "/" ? "" : basepath;
		const router = createRouter({
			routeTree,
			basepath,
			history: createMemoryHistory({
				initialEntries: [`${mount}/organizations`],
			}),
		});
		const location = router.buildLocation({
			to: "/organizations",
			search: { q: "term" },
			hash: "secret",
		});
		await assert.rejects(
			() => requireUser({ location }),
			(error) => {
				assert.ok(isRedirect(error));
				assert.equal(error.options.to, "/login");
				assert.deepEqual(error.options.search, {
					redirect: `${mount}/organizations?q=term`,
				});
				return true;
			}
		);
	}
});
