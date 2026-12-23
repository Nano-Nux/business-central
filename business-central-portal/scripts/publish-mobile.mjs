// Publishes mobile-dist/portal_bundle.zip as an in-app update. The backend reads
// it from the file server; see internal/portalbundle in the backend for the layout.
import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { strFromU8, unzipSync } from "fflate";

// The file server accepts at most 1 MB per request.
const PART_BYTES = 900_000;
const ATTEMPTS = 4;

const filer = process.env.SEAWEEDFS_FILER_URL?.trim().replace(/\/+$/, "");
const authorization = process.env.SEAWEEDFS_FILER_AUTHORIZATION?.trim();
if (!filer || !authorization) {
  console.error(
    "Set SEAWEEDFS_FILER_URL and SEAWEEDFS_FILER_AUTHORIZATION in business-central-portal/.env.publish.",
  );
  process.exit(1);
}

async function request(name, init = {}) {
  for (let attempt = 1; ; attempt++) {
    let problem;
    try {
      const response = await fetch(`${filer}/portal-updates/${name}`, {
        ...init,
        headers: { Authorization: authorization, ...init.headers },
        signal: AbortSignal.timeout(60_000),
      });
      if (response.ok) return Buffer.from(await response.arrayBuffer());
      problem = `the file server answered ${response.status}`;
      if (response.status === 401) problem += "; check SEAWEEDFS_FILER_AUTHORIZATION";
      if (response.status < 500) attempt = ATTEMPTS;
    } catch (error) {
      problem = error.cause?.message ?? error.message;
    }
    if (attempt >= ATTEMPTS) throw new Error(`${name}: ${problem}`);
    await new Promise((resolve) => setTimeout(resolve, attempt * 2000));
  }
}

function upload(name, content, type) {
  return request(name, { method: "PUT", body: content, headers: { "Content-Type": type } });
}

async function publish() {
  const path = fileURLToPath(new URL("../mobile-dist/portal_bundle.zip", import.meta.url));
  const archive = await readFile(path).catch(() => {
    throw new Error("mobile-dist/portal_bundle.zip is missing. Run npm run build:mobile first.");
  });
  const manifest = JSON.parse(
    strFromU8(
      unzipSync(archive, { filter: (file) => file.name === "manifest.json" })["manifest.json"],
    ),
  );
  const sha256 = createHash("sha256").update(archive).digest("hex");
  const parts = Math.ceil(archive.length / PART_BYTES);
  console.log(
    `Publishing ${manifest.release}, built ${new Date(manifest.built_at * 1000).toLocaleString()}, to ${filer}`,
  );

  for (let part = 0; part < parts; part++) {
    const content = archive.subarray(part * PART_BYTES, (part + 1) * PART_BYTES);
    const name = `${sha256}/${part}`;
    await upload(name, content, "application/octet-stream");
    if (!content.equals(await request(name))) throw new Error(`${name}: stored incorrectly`);
    console.log(`Uploaded part ${part + 1} of ${parts}`);
  }

  // Written last, so apps never see an incomplete update.
  const { version, release, built_at, native_api, notes } = manifest;
  const latest = {
    version,
    release,
    built_at,
    native_api,
    notes,
    sha256,
    size_bytes: archive.length,
    parts,
    published_at: new Date().toISOString(),
  };
  await upload("latest.json", JSON.stringify(latest), "application/json");
  console.log("Published. Apps are offered it within about a minute.");
}

await publish().catch((error) => {
  console.error(`Not published. ${error.message}`);
  process.exit(1);
});
