import { setupGoogle } from "@convex-dev/auth/methods/google/server";
import { setupConvexAuth } from "@convex-dev/auth/server";

import { components, internal } from "./_generated/api";
import { env } from "./_generated/server";

const core = setupConvexAuth({ component: components.auth });
export const { isAuthenticated, refreshSession, signOut } = core;

// SITE_URL is the website Google sign-in returns to after Convex handles
// the callback at CONVEX_SITE_URL/oauth/google/callback.
const allowedRedirectOrigins = [
	"http://localhost:3004",
	env.CONVEX_SITE_URL,
	...(env.SITE_URL ? [env.SITE_URL] : []),
];

export const { completeSignInWithGoogle, startSignInWithGoogle } = setupGoogle(
	core,
	{
		allowedRedirectOrigins,
		component: components.authGoogle,
	}
).attachUserCallbacks({
	createUser: internal.users.createUser,
	onSignIn: internal.users.onSignIn,
});
