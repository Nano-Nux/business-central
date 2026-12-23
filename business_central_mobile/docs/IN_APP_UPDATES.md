# In-app updates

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

3. Upload `business-central-portal/mobile-dist/portal_bundle.zip` to the backend's
   `PORTAL_BUNDLES_DIR`. Upload under another name, then rename it to
   `portal_bundle.zip`, so apps never see a partial file.

Apps check at launch, when the connection returns, and every six hours. Deploy
backend changes that the new screens need first. To withdraw an update, publish a
new build of the older code; removing the file only stops further installs.

## Server setup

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
  Archives are not signed, so write access to `PORTAL_BUNDLES_DIR` is equivalent
  to publishing code to every app.
- The new screens must report that they started within 60 seconds in the
  foreground. Otherwise the
  previous version returns, and the popup does not offer the failed one again.
- The address inside the WebView does not change, so the session, preferences and
  unsynchronized work are kept. The SQLite database is not touched.
- An APK with a newer portal replaces an older downloaded one.
