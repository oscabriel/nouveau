import tailwindcss from "@tailwindcss/vite";
import { tanstackRouter } from "@tanstack/router-plugin/vite";
import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";

export default defineConfig({
	build: {
		rolldownOptions: {
			output: {
				codeSplitting: {
					// Cache the framework and Convex client across app releases.
					groups: [
						{
							name: "react",
							test: /node_modules[\\/](?:react|react-dom|scheduler)[\\/]/u,
						},
						{
							name: "convex",
							test: /node_modules[\\/](?:convex|@convex-dev[\\/]auth)[\\/]/u,
						},
					],
				},
			},
		},
	},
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
		port: 3004,
		strictPort: true,
	},
});
