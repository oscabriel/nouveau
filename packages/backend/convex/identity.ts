import { getAuthUserId } from "@convex-dev/auth/server";

import type { Id } from "./_generated/dataModel";
import type { MutationCtx, QueryCtx } from "./_generated/server";
import { canPresent } from "./readOnly";

// Resolve the session through Convex Auth, then check the current presenter.
export const requireUserId = async (
	ctx: QueryCtx | MutationCtx
): Promise<Id<"users">> => {
	const userId = await getAuthUserId(ctx);
	if (userId === null) {
		throw new Error("Sign in required");
	}
	const user = await ctx.db.get("users", userId);
	if (user === null || !canPresent(user)) {
		throw new Error("Unknown user");
	}
	return userId;
};

/** Like requireUserId but returns null instead of throwing when signed out. */
export const optionalUserId = async (
	ctx: QueryCtx | MutationCtx
): Promise<Id<"users"> | null> => {
	const userId = await getAuthUserId(ctx);
	if (userId === null) {
		return null;
	}
	const user = await ctx.db.get("users", userId);
	if (user === null || !canPresent(user)) {
		return null;
	}
	return userId;
};
