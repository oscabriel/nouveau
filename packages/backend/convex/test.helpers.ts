import type { convexTest } from "convex-test";
import { defineSchema, queryGeneric } from "convex/server";
import { v } from "convex/values";

import type { Id } from "./_generated/dataModel";

// Keep app tests independent of Google. Convex Auth still has to resolve the
// session before it can use the app user ID.
const getSession = queryGeneric({
	args: { sessionId: v.string() },
	handler: (_, { sessionId }) =>
		sessionId.startsWith("test:") ? { userId: sessionId.slice(5) } : null,
});

export const asUser = (
	t: ReturnType<typeof convexTest>,
	userId: Id<"users">
): ReturnType<typeof t.withIdentity> => {
	t.registerComponent("auth", defineSchema({}), {
		"./_generated/server.ts": () => Promise.resolve({}),
		"./public.ts": () => Promise.resolve({ getSession }),
	});
	return t.withIdentity({ subject: `test:${userId}` });
};
