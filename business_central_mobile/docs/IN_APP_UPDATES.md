# In-app updates

For step-by-step release instructions, see the
[app update guide](../../docs/APP_UPDATE_GUIDE.md). This page covers how it works.

The Android ONLINE app can replace its packaged portal screens without a new APK
or a store visit. Updates are optional: a popup offers each new version once, and
**Settings > App update** installs it at any time.

Download progress appears on the App update page, in a popup on other screens, and
in an Android notification that ends with the result. Android 13 and later ask for
notification permission at the first update; refusing hides only the notification.
The download can continue while the app is in the background, but there is no
foreground service: if Android ends the app, the person starts the update again.

FULLY_OFFLINE never contacts a server and has no in-app updates. iOS ONLINE opens
the hosted portal, which is always current.

## Publish an update

1. Optionally raise `version` in `business-central-portal/package.json`. People see
   it with the build date.
2. Build, with optional text for the popup:

   ```bash
   cd business-central-portal && RELEASE_NOTES="Faster checkout" npm run build:mobile
   ```

3. Upload it to the file server:

   ```bash
   cd business-central-portal && npm run publish:mobile
   ```

Apps check at launch, when the connection returns, and every six hours. Deploy
backend changes that the new screens need first. To withdraw an update, publish a
new build of the older code; removing the update only stops further installs.

## Server setup

The backend reads updates from the file server it already uses for images
(`SEAWEEDFS_FILER_URL` and `SEAWEEDFS_FILER_AUTHORIZATION`), so hosts without a
permanent disk, such as Render's free plan, need no extra setup. To publish, create
`business-central-portal/.env.publish` with the same two values. Git ignores it:

```sh
SEAWEEDFS_FILER_URL=https://business-central-filer.nanonux.com
SEAWEEDFS_FILER_AUTHORIZATION="Bearer <token>"
```

The archive is stored under `/portal-updates/` in parts below the proxy's 1 MB
request limit. Earlier updates stay there, about 12 MB each. If the file server is
unreachable, apps report that they cannot check and try again later.

### Alternative: a folder on the backend server

A `portal_bundle.zip` in `PORTAL_BUNDLES_DIR` takes precedence over the file server.
Upload under another name, then rename it, so apps never see a partial file.

`PORTAL_BUNDLES_DIR` defaults to `./data/bundles`. In production that is inside the
release directory and disappears with the next deployment. New servers set up with
`deploy/setup-vps.sh` use the data disk. On an existing server, create the folder,
add this to `/etc/business-central/backend.env`, install the updated
`deploy/init.d/business-central-backend`, and restart the backend:

```sh
export PORTAL_BUNDLES_DIR='/data/business-central/bundles'
```

## What still needs a new APK

Flutter/Dart code, Android permissions, plugins and `.env` values are part of the
APK. When the portal starts to need a new native capability, raise `NATIVE_API` in
`business-central-portal/scripts/build-mobile.mjs` and `portalNativeApi` in
`lib/core/bundle/portal_update_service.dart` together. Older apps then show that a
new app is required instead of installing screens they cannot run.

## Safety

- Only the configured backend is used; production requires HTTPS. The archive's
  SHA-256 and the combined hash of its files must match before anything changes.
  Archives are not signed, so the filer token, like write access to
  `PORTAL_BUNDLES_DIR`, is equivalent to publishing code to every app.
- The new screens must report that they started within 60 seconds in the
  foreground. Otherwise the
  previous version returns, and the popup does not offer the failed one again.
- The address inside the WebView does not change, so the session, preferences and
  unsynchronized work are kept. The SQLite database is not touched.
- An APK with a newer portal replaces an older downloaded one.
