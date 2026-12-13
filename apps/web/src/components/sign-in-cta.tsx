import {
	useOauth,
	useSignInWithGoogle,
} from "@convex-dev/auth/methods/google/react";
import { api } from "@nouveau/backend/convex/_generated/api";
import type { ReactNode } from "react";
import { useState } from "react";

import { primaryButtonClass } from "@/lib/ui";

const signInErrors = {
	ACCESS_DENIED: "Google sign-in was cancelled or denied.",
	EXPIRED: "This sign-in link expired. Please try again.",
	INVALID_FLOW: "Please restart sign-in in this tab.",
	OTHER_ERROR: "Sign-in failed. Please try again.",
};

export const useGoogleSignIn = () => {
	const { signIn } = useSignInWithGoogle(api.auth);
	const { flowError } = useOauth();
	const [startFailed, setStartFailed] = useState(false);
	const start = async () => {
		setStartFailed(false);
		const result = await signIn();
		setStartFailed(result.status === "error");
	};
	const error = flowError && signInErrors[flowError.error];
	return { error: startFailed ? signInErrors.OTHER_ERROR : error, start };
};

/**
 * Primary Google sign-in: a square black block with a tracked caps label,
 * the one filled control in the system. OAuth flow errors render beside it.
 */
export const SignInCta = () => {
	const { error, start } = useGoogleSignIn();
	return (
		<div className="flex flex-wrap items-center gap-4">
			<button className={primaryButtonClass} onClick={start} type="button">
				Sign in with Google
			</button>
			{error !== null && (
				<span className="text-destructive text-sm" role="alert">
					{error}
				</span>
			)}
		</div>
	);
};

/**
 * A signed-out page's body: one grey sentence saying what signing in
 * unlocks, then the button. Settings tabs, Add a roaster, and the pane
 * all use it, so the signed-out state reads the same everywhere.
 */
export const SignInPrompt = ({
	children,
	className = "",
}: {
	children: ReactNode;
	className?: string;
}) => (
	<div className={className}>
		<p className="text-muted-foreground max-w-prose text-sm md:text-[15px]">
			{children}
		</p>
		<div className="mt-6">
			<SignInCta />
		</div>
	</div>
);
