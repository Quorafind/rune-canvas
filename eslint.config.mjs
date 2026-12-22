import { defineConfig, globalIgnores } from "eslint/config";
import obsidianmd from "eslint-plugin-obsidianmd";

export default defineConfig([
  globalIgnores([
    "node_modules/**",
    "dist/**",
    "target/**",
    ".upstream/**",
    "crates/**",
    "web/generated/**",
    "tests/**",
    "tools/**",
    "docs/**",
    "examples/**",
    "obsidian/manifest.json",
    "obsidian/smoke.mjs",
    "morz/manifest.json",
    "versions.json",
    "main.js",
    "styles.css",
    "**/*.test.*",
  ]),
  ...obsidianmd.configs.recommended,
  {
    files: ["web/pdf-loader.js"],
    languageOptions: {
      globals: {
        __RUNE_PDF_ASSETS__: "readonly",
      },
    },
  },
  {
    // 独立静态网页入口，不打包进 Obsidian 插件，不使用 Obsidian 专属全局对象。
    files: ["web/browser.js"],
    rules: {
      "obsidianmd/prefer-active-doc": "off",
      "obsidianmd/prefer-window-timers": "off",
      "no-restricted-globals": "off",
      "no-alert": "off",
    },
  },
]);
