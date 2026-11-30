import { defineConfig } from "@playwright/test";

export default defineConfig({
  testDir: "./tests/pages",
  workers: 1,
  use: { baseURL: "http://127.0.0.1:3130", browserName: "chromium" },
  webServer: {
    command: "vite preview --host 127.0.0.1 --port 3130 --strictPort",
    url: "http://127.0.0.1:3130/pai/",
    reuseExistingServer: false,
    env: { PAI_BUILD_BASE: "/pai/" },
  },
});
