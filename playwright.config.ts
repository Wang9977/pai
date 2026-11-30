import { defineConfig } from "@playwright/test";
import bcrypt from "bcryptjs";

export default defineConfig({
  testDir: "./tests/e2e",
  fullyParallel: false,
  workers: 1,
  use: { baseURL: "http://127.0.0.1:3107", browserName: "chromium" },
  projects: [
    { name: "review", testMatch: "review.spec.ts" },
    { name: "login", testMatch: "auth.spec.ts", use: { baseURL: "http://127.0.0.1:3109" } },
  ],
  webServer: [{
    command: "npm start",
    url: "http://127.0.0.1:3107/api/health",
    reuseExistingServer: false,
    env: {
      PORT: "3107", PAI_DATA_DIR: "./test-results/e2e-data",
      PAI_PROVIDER: "", PAI_MODEL: "", PAI_API_KEY: "",
      PAI_LOGIN_USER: "", PAI_LOGIN_PASSWORD_HASH: "", PAI_PUBLIC_ORIGIN: "",
    },
  }, {
    command: "npm start",
    url: "http://127.0.0.1:3109/api/health",
    reuseExistingServer: false,
    env: {
      PORT: "3109", PAI_DATA_DIR: "./test-results/e2e-auth-data",
      PAI_PROVIDER: "", PAI_MODEL: "", PAI_API_KEY: "",
      PAI_LOGIN_USER: "pai", PAI_LOGIN_PASSWORD_HASH: bcrypt.hashSync("browser-test-password", 4),
      PAI_PUBLIC_ORIGIN: "",
    },
  }],
});
