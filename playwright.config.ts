import { defineConfig } from "@playwright/test";

export default defineConfig({
  testDir: "./tests/e2e",
  fullyParallel: false,
  workers: 1,
  use: { baseURL: "http://127.0.0.1:3107", browserName: "chromium" },
  webServer: {
    command: "npm start",
    url: "http://127.0.0.1:3107/api/health",
    reuseExistingServer: false,
    env: {
      PORT: "3107", PAI_DATA_DIR: "./test-results/e2e-data",
      PAI_PROVIDER: "", PAI_MODEL: "", PAI_API_KEY: "",
    },
  },
});
