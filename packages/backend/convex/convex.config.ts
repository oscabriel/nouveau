import agentmail from "@agentmail/convex/convex.config";
import agent from "@convex-dev/agent/convex.config";
import aggregate from "@convex-dev/aggregate/convex.config";
import authGoogle from "@convex-dev/auth/components/google/convex.config";
import auth from "@convex-dev/auth/convex.config";
import rateLimiter from "@convex-dev/rate-limiter/convex.config";
import staticHosting from "@convex-dev/static-hosting/convex.config";
import workpool from "@convex-dev/workpool/convex.config";
import firecrawl from "@firecrawl/firecrawl-convex/convex.config";
import { defineApp } from "convex/server";
import { v } from "convex/values";

// Static hosting owns "/", app endpoints use "/api", and Google returns to
// the registered callback at "/oauth/google/callback".
const app = defineApp({
	env: {
		// AgentMail reads this component-side (its actions run in the
		// component's isolated env namespace, which never sees the app's
		// deployment env vars), so it must be wired through app.use below.
		AGENTMAIL_API_KEY: v.string(),
		// Alert emails send only when this is "true". Unset (the default since
		// the hackathon ended) means Drop events still land in the feed but
		// nothing reaches AgentMail.
		ALERT_EMAILS_ENABLED: v.optional(v.string()),
		AUTH_GOOGLE_CLIENT_ID: v.string(),
		AUTH_GOOGLE_CLIENT_SECRET: v.string(),
		// Set only on a dedicated demo deployment. "closed" keeps it browse-only.
		DEMO_PRESENTER: v.optional(v.string()),
		FIRECRAWL_API_KEY: v.string(),
		// Webhook deliveries are signature-checked only when this is set.
		FIRECRAWL_WEBHOOK_SECRET: v.optional(v.string()),
		// Optional so an unconfigured recommendation feature cannot break browsing.
		OPENAI_API_KEY: v.optional(v.string()),
		// Origin the OAuth flow may redirect back to (the browsed dev/prod URL).
		SITE_URL: v.optional(v.string()),
		// Optional: the Jev shadow check (lotClassifierShadow) is a no-op
		// without it, and classification never depends on the key.
		TYPESAFE_API_KEY: v.optional(v.string()),
		// "admin" requires DEMO_PRESENTER. "true" enables normal app writes.
		// Leave unset on a read-only archive.
		WRITES_ENABLED: v.optional(v.string()),
	},
	httpPrefix: "/api",
});
app.use(staticHosting, { httpPrefix: "/" });
// Email alerts (build order step 4). Credentials are read component-side,
// so AGENTMAIL_API_KEY is wired from the app's deployment env into the
// component's env namespace here; setting it on the deployment alone does
// nothing for the component.
app.use(agentmail, {
	env: {
		AGENTMAIL_API_KEY: app.env.AGENTMAIL_API_KEY,
	},
});
app.use(aggregate);
app.use(rateLimiter);
app.use(workpool, { name: "recommendationPool" });
// Durable threads and message history for the next-bag agent loop (ADR-0017).
app.use(agent);
// Mounts the crawl webhook route at <site>/firecrawl/webhook.
app.use(firecrawl, {
	env: {
		FIRECRAWL_API_KEY: app.env.FIRECRAWL_API_KEY,
		FIRECRAWL_WEBHOOK_SECRET: app.env.FIRECRAWL_WEBHOOK_SECRET,
	},
	httpPrefix: "/firecrawl/",
});
app.use(auth);
app.use(authGoogle, {
	env: {
		CLIENT_ID: app.env.AUTH_GOOGLE_CLIENT_ID,
		CLIENT_SECRET: app.env.AUTH_GOOGLE_CLIENT_SECRET,
	},
	httpPrefix: "/oauth/google",
});

export default app;
