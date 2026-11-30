import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";

export default defineConfig({
  base: process.env.PAI_BUILD_BASE || "/",
  plugins: [react()],
  build: { outDir: "dist" },
});
