import { defineConfig } from "@playwright/test";
const chatSuite = "**/computer-chat.spec.ts";
export default defineConfig({
  testDir: "./tests/ui",
  fullyParallel: false,
  workers: 1,
  timeout: 30000,
  // Run sequentially, with a fresh Chrome worker for the mocked chat suite.
  projects: [
    { name: "app", testIgnore: chatSuite },
    { name: "chat", testMatch: chatSuite },
  ],
  use: {
    baseURL: "http://127.0.0.1:4320",
    channel: "chrome",
    trace: "retain-on-failure",
  },
  globalSetup: "./tests/ui-setup.mjs",
  reporter: [["list"]],
});
