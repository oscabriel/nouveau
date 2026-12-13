// Read-only archive mode: recurring crawls, stale sweeps, and pruners are
// paused so the deployment stays idle on the Convex free tier.

import { cronJobs } from "convex/server";

const crons = cronJobs();

export default crons;
