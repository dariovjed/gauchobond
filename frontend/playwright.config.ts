import { defineConfig } from "@playwright/test";
import { existsSync } from "node:fs";
import { fileURLToPath } from "node:url";

const baseURL = process.env.DEV003_WEB_URL;
if (!baseURL || !/^http:\/\/127\.0\.0\.1:[0-9]+$/.test(baseURL)) {
  throw new Error("Start browser validation with just test-browser on the local Yaci demo.");
}
const arm64Runtime = fileURLToPath(new URL("./.browser-runtime/usr/lib/aarch64-linux-gnu", import.meta.url));
const fonts = fileURLToPath(new URL("./.browser-runtime/fonts.conf", import.meta.url));
if (process.platform === "linux" && process.arch === "arm64" && existsSync(arm64Runtime)) {
  process.env.LD_LIBRARY_PATH = [arm64Runtime, process.env.LD_LIBRARY_PATH].filter(Boolean).join(":");
}
if (existsSync(fonts)) {
  process.env.FONTCONFIG_FILE = fonts;
  process.env.XDG_CACHE_HOME = fileURLToPath(new URL("./.browser-runtime", import.meta.url));
}

export default defineConfig({
  testDir: "./browser",
  outputDir: "./test-results/browser",
  workers: 1,
  timeout: 95_000,
  expect: { timeout: 15_000 },
  reporter: "list",
  use: {
    baseURL, browserName: "chromium", headless: true,
    viewport: { width: 1440, height: 900 },
    screenshot: "only-on-failure",
  },
});
