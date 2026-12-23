import { build } from "vite";
import { fileURLToPath } from "node:url";
import { resolve, dirname, relative, sep } from "node:path";
import { mkdir, readFile, writeFile, readdir } from "node:fs/promises";
import { createHash } from "node:crypto";
import { zipSync } from "fflate";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const output = resolve(root, "../business_central_mobile/assets/portal");
// Raise together with portalNativeApi in the mobile portal_update_service.dart
// when the portal starts needing a new native bridge. Installed apps with a lower
// number are then told to install a new app instead of receiving this patch.
const NATIVE_API = 1;
// Reuse the portal React screens and CSS. Only navigation/image transport differs
// from the server-hosted Next build; runtime entity IDs remain fully dynamic.
await build({
  configFile: false,
  root,
  publicDir: "public",
  resolve: {
    alias: {
      "next/navigation": resolve(root, "mobile/navigation.tsx"),
      "next/link": resolve(root, "mobile/navigation.tsx"),
      "next/image": resolve(root, "mobile/image.tsx"),
      "@": root,
    },
  },
  define: {
    "process.env.NODE_ENV": '"production"',
    // Supplied at launch by /runtime-config.js, so one bundle serves both modes.
    "process.env.NEXT_PUBLIC_API_URL": "globalThis.BusinessCentralApiUrl",
    "process.env.NEXT_PUBLIC_FILE_SERVER_URL": "globalThis.BusinessCentralFileServerUrl",
    "process.env.NEXT_PUBLIC_EMBEDDED_MOBILE": '"1"',
  },
  plugins: [
    {
      name: "embedded-client-page-params",
      transform(code, id) {
        if (
          !id.replaceAll("\\", "/").includes("/app/") ||
          !id.endsWith("/page.tsx") ||
          !code.includes("export default async function")
        )
          return;
        return {
          code:
            'import { use as useMobileParams } from "react";\n' +
            code
              .replace("export default async function", "export default function")
              .replaceAll("(await params)", "useMobileParams(params)")
              .replaceAll("await params", "useMobileParams(params)"),
          map: null,
        };
      },
    },
  ],
  build: {
    outDir: output,
    emptyOutDir: true,
    rollupOptions: { input: resolve(root, "mobile/index.html") },
  },
});
const html = await readFile(resolve(output, "mobile/index.html"), "utf8");
await writeFile(resolve(output, "index.html"), html);
const files = [];
async function collect(directory) {
  for (const entry of await readdir(directory, { withFileTypes: true })) {
    const path = resolve(directory, entry.name);
    if (entry.isDirectory()) await collect(path);
    else files.push(relative(output, path).split(sep).join("/"));
  }
}
await collect(output);
files.sort();
const digest = createHash("sha256");
for (const file of files) digest.update(file).update(await readFile(resolve(output, file)));
const { version: release } = JSON.parse(await readFile(resolve(root, "package.json"), "utf8"));
const manifest = JSON.stringify(
  {
    version: digest.digest("hex"),
    release,
    built_at: Math.floor(Date.now() / 1000),
    native_api: NATIVE_API,
    notes: (process.env.RELEASE_NOTES ?? "").trim(),
    files,
  },
  null,
  2,
);
await writeFile(resolve(output, "manifest.json"), manifest);
// The same assets as an in-app update. Upload this file to the backend's
// PORTAL_BUNDLES_DIR to offer it to installed apps.
const archive = { "manifest.json": Buffer.from(manifest) };
for (const file of files) archive[file] = await readFile(resolve(output, file));
const patch = resolve(root, "mobile-dist/portal_bundle.zip");
await mkdir(dirname(patch), { recursive: true });
await writeFile(patch, zipSync(archive));
console.log(`In-app update: ${patch}`);
// Flutter does not recursively include nested asset directories. Generate the
// asset list from the build, so every chunk/font/image is packaged.
const pubspec = resolve(root, "../business_central_mobile/pubspec.yaml");
let yaml = await readFile(pubspec, "utf8");
const assetBlock = [
  "    # BEGIN GENERATED PORTAL ASSETS",
  ...[...new Set(["", ...files.map((file) => dirname(file)).filter((dir) => dir !== ".")])]
    .sort()
    .map((dir) => `    - assets/portal/${dir ? dir + "/" : ""}`),
  "    # END GENERATED PORTAL ASSETS",
].join("\n");
yaml = yaml
  .replace(/    # BEGIN GENERATED PORTAL ASSETS[\s\S]*?    # END GENERATED PORTAL ASSETS\r?\n?/, "")
  .replace(/(    - \.env\r?\n)/, `$1${assetBlock}\n`);
await mkdir(output, { recursive: true });
await writeFile(pubspec, yaml);
