import { AgentMail } from "@agentmail/convex";
import { httpRouter } from "convex/server";

import { components } from "./_generated/api";
import { httpAction } from "./_generated/server";
import { isDemo, isReadOnly, READ_ONLY_MESSAGE } from "./readOnly";

const agentmail = new AgentMail(components.agentmail);

// App endpoints live under /api. The Google component owns /oauth/google/callback.
const http = httpRouter();

// Inbound AgentMail webhook: delivery lifecycle events for sent alerts (and,
// from v1.1, replies threading into the user's inbox). Serves 500s until
// AGENTMAIL_WEBHOOK_SECRET is set on the deployment; register
// <CONVEX_SITE_URL>/api/agentmail/webhook with AgentMail.
http.route({
	handler: httpAction((ctx, req) => {
		if (isReadOnly() || isDemo()) {
			return Promise.resolve(new Response(READ_ONLY_MESSAGE, { status: 410 }));
		}
		return agentmail.handleWebhook(
			// The component's RunMutationCtx is structural ({ runMutation }); the
			// httpAction ctx satisfies it at runtime, but its data-model generic
			// doesn't line up with the component's.
			ctx as unknown as Parameters<typeof agentmail.handleWebhook>[0],
			req
		);
	}),
	method: "POST",
	path: "/agentmail/webhook",
});

export default http;
