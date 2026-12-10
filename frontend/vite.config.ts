import { configDefaults, defineConfig } from "vitest/config";

export default defineConfig(({ command }) => ({
  test: { exclude: [...configDefaults.exclude, "browser/**"] },
  server: {
    host: "127.0.0.1", port: 5173, strictPort: true, cors: false,
    proxy: {
      "/api": { target: process.env.GAUCHOBOND_WEB_API_TARGET ?? "http://127.0.0.1:3000", rewrite: (path) => path.slice(4) },
      ...(command === "serve" && process.env.VITE_GAUCHOBOND_DEMO === "1" && process.env.GAUCHOBOND_DEMO_TARGET ? {
        "/local-demo": { target: process.env.GAUCHOBOND_DEMO_TARGET, headers: { "x-gauchobond-demo": process.env.GAUCHOBOND_DEMO_ACCESS ?? "" } },
      } : {}),
    },
  },
}));
