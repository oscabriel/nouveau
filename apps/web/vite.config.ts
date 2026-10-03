import tailwindcss from "@tailwindcss/vite";
import { tanstackRouter } from "@tanstack/router-plugin/vite";
import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";

export default defineConfig(() => {
	return {
		plugins: [
			tailwindcss(),
			tanstackRouter({
				autoCodeSplitting: true,
				target: "react",
			}),
			react(),
		],
		resolve: {
			tsconfigPaths: true,
		},
		server: {
			host: "127.0.0.1",
			// `porch run` leases the port and sets PORT; it also sets the allowed
			// host through __VITE_ADDITIONAL_SERVER_ALLOWED_HOSTS. Without porch,
			// the server is plain localhost.
			port: Number(process.env.PORT) || 3004,
			strictPort: true,
		},
	};
});
