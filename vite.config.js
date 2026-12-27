import { defineConfig } from "vite";
import { cpSync, existsSync } from "node:fs";
import { resolve } from "node:path";

function copyImagesPlugin() {
  return {
    name: "copy-images",
    closeBundle() {
      const src = resolve(__dirname, "images");
      const dest = resolve(__dirname, "dist/images");
      if (existsSync(src)) {
        cpSync(src, dest, { recursive: true });
      }
    }
  };
}

export default defineConfig({
  base: "./",
  build: {
    outDir: "dist",
    emptyOutDir: true
  },
  plugins: [copyImagesPlugin()]
});
