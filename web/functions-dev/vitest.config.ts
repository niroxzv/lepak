import { defineConfig } from "vitest/config";

// Plain Node vitest (Node 24 ships fetch/Request/Response/crypto). OneMap and the
// Workers Cache API are mocked in test/helpers.ts, so no workerd pool is needed.
export default defineConfig({
  test: { include: ["test/**/*.test.ts"], environment: "node" },
});
