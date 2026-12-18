import { defineConfig } from "vitest/config";
import react from "@vitejs/plugin-react";
import path from "path";

// Scoped test config for the staking feature only (components/staking,
// lib/web3). Not wired into any build step or CI — added specifically
// to let the staking frontend be tested with mocked wallet/contract
// responses, without a real browser or a real blockchain wallet.
export default defineConfig({
  plugins: [react()],
  test: {
    environment: "jsdom",
    globals: true,
    include: ["test/frontend/**/*.test.{ts,tsx}"],
  },
  resolve: {
    alias: {
      "@": path.resolve(__dirname, "."),
    },
  },
});
