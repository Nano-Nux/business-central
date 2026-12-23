import { defineConfig, globalIgnores } from "eslint/config";
import nextVitals from "eslint-config-next/core-web-vitals";
import nextTs from "eslint-config-next/typescript";

const eslintConfig = defineConfig([
  ...nextVitals,
  ...nextTs,
  {
    // Native dialogs are invisible in the mobile WebView and cannot be styled
    // or translated. Use confirmDialog/alertDialog from components/app-dialogs.
    rules: {
      "no-restricted-globals": [
        "error",
        { name: "confirm", message: "Use confirmDialog from components/app-dialogs." },
        { name: "alert", message: "Use alertDialog from components/app-dialogs." },
        { name: "prompt", message: "Use an in-app form dialog instead." },
      ],
      "no-restricted-properties": [
        "error",
        { object: "window", property: "confirm", message: "Use confirmDialog." },
        { object: "window", property: "alert", message: "Use alertDialog." },
        { object: "window", property: "prompt", message: "Use an in-app form dialog." },
      ],
      "react/button-has-type": "error",
    },
  },
  // Override default ignores of eslint-config-next.
  globalIgnores([
    // Default ignores of eslint-config-next:
    ".next/**",
    "out/**",
    "build/**",
    "next-env.d.ts",
  ]),
]);

export default eslintConfig;
