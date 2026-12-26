import { defineConfig } from "@playwright/test";
export default defineConfig({
  testDir: "tests",
  use: {
    channel: process.env.CI ? undefined : "chrome",
    baseURL: "http://localhost:4190",
  },
  webServer: {
    command: "npx vite preview --port 4190 --strictPort",
    url: "http://localhost:4190",
    reuseExistingServer: !process.env.CI,
  },
});
