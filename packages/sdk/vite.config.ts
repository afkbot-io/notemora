import { defineConfig } from "vite";

export default defineConfig({
  build: {
    license: { fileName: "THIRD_PARTY_LICENSES.md" },
    lib: {
      entry: "src/index.ts",
      formats: ["es"],
      fileName: () => "review.js",
    },
  },
});
