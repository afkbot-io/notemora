import { defineConfig } from "vite";

export default defineConfig({
  plugins: [
    {
      name: "sandbox-image-decode",
      // В скрытом iframe кадр может не прийти. После decode() копия canvas
      // уже готова к сериализации. Планировщик самой страницы не меняем.
      transform(code, id) {
        if (!id.endsWith("/html-to-image/es/util.js")) return;
        const wait = "requestAnimationFrame(() => resolve(img))";
        if (!code.includes(wait))
          this.error(
            "Проверьте декодирование canvas после обновления html-to-image",
          );
        return code.replace(wait, "resolve(img)");
      },
    },
  ],
  build: {
    license: { fileName: "THIRD_PARTY_LICENSES.md" },
    lib: {
      entry: "src/index.ts",
      formats: ["es"],
      fileName: () => "review.js",
    },
  },
});
