/**
 * Read-only archive mode defaults on so production builds stay safe without
 * auth or write traffic. Set `VITE_READ_ONLY=false` locally to restore full
 * sign-in and write controls against a writable backend.
 */
export const READ_ONLY = import.meta.env.VITE_READ_ONLY !== "false";
