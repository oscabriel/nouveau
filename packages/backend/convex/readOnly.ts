import { ConvexError } from "convex/values";

import { env } from "./_generated/server";

// Admin mode must stay restricted even if the email setting is removed.
export const isDemo = (): boolean =>
	env.WRITES_ENABLED === "admin" || env.DEMO_PRESENTER !== undefined;

export const canPresent = (user: {
	email?: string;
	emailVerified?: boolean;
}): boolean =>
	!isDemo() ||
	(user.emailVerified === true &&
		!!user.email &&
		user.email.toLowerCase() === env.DEMO_PRESENTER?.trim().toLowerCase());

export const READ_ONLY_MESSAGE = "Nouveau is in read-only archive mode.";

/**
 * Fail-closed archive switch: public mutations, new sign-ins, webhooks, and
 * on-view page reads stay off by default. Admin mode requires an address.
 */
export const isReadOnly = (): boolean => {
	if (env.WRITES_ENABLED === "admin") {
		return !env.DEMO_PRESENTER?.trim();
	}
	return env.WRITES_ENABLED !== "true";
};

/** Reject a write mutation while the deployment is frozen in archive mode. */
export const assertWritable = (): void => {
	if (isReadOnly()) {
		throw new ConvexError(READ_ONLY_MESSAGE);
	}
};
