# App update guide

How to release changes to the Android app. Run every command from the
`business-central` folder.

For how the updater works inside, see
[`IN_APP_UPDATES.md`](../business_central_mobile/docs/IN_APP_UPDATES.md).

## Which update do I need?

The app has two parts: the **portal screens**, and the **Flutter app** around them
that provides the camera scanner, Bluetooth printing, file picker and notifications.

| What you changed | What to do | New APK? |
|---|---|---|
| Only `business-central-portal`: pages, design, text, reports, bug fixes | [A. Send new screens](#a-send-new-screens-no-new-apk) | No |
| Only the backend | Push to `main`; Render deploys it | No |
| Anything in `business_central_mobile`: Flutter code, `.env`, permissions, plugins | [B. Release a new APK](#b-release-a-new-apk) | Yes |
| The portal uses a phone feature the app does not have yet, such as fingerprint login | [C. Add a phone feature](#c-add-a-phone-feature) | Yes |

`npm run build:mobile` changes `assets/portal` and may change the asset list in
`pubspec.yaml`. Those changes alone do not need a new APK.

In-app updates reach **Android phones in `ONLINE` mode with version 2.0.0 or later**.

- Older apps have no updater. Their users must install a newer APK once.
- iPhones in `ONLINE` mode open the portal website, so they change when it is deployed.
- `FULLY_OFFLINE` apps never contact a server and always need a new app.

## One-time setup

Create the file `business-central-portal/.env.publish`:

```sh
SEAWEEDFS_FILER_URL=https://business-central-filer.nanonux.com
SEAWEEDFS_FILER_AUTHORIZATION="Bearer YOUR_TOKEN"
```

Use the same two values as the backend's environment variables in Render. The names
come from the old file storage; the values now belong to the Nginx file server.

**Keep the token private.** Anyone who has it can send code to every phone. Git
ignores this file, so it stays on your computer.

## A. Send new screens (no new APK)

1. Raise the portal version, for example from 2.0.0 to 2.0.1. Users see this number:

   ```bash
   cd business-central-portal && npm version patch --no-git-tag-version
   ```

2. Commit and push to `main`. If the backend changed too, wait until Render has
   deployed it before you continue.

3. Build the new screens. Users see the text in quotes in the update popup:

   ```bash
   cd business-central-portal && RELEASE_NOTES="Faster checkout" npm run build:mobile
   ```

4. Send them to phones:

   ```bash
   cd business-central-portal && npm run publish:mobile
   ```

   It worked if the last line starts with `Published.` If it stops with
   `Not published.`, phones still get the previous update; run it again.

5. Open <https://business-central-backend.nanonux.com/api/v1/portal-bundle/version>
   after a minute. It should show `"available":true` and your new version in
   `release`.

6. Update your own phone first and check the screens you changed.

### What users see

- The app checks when it opens, when the internet returns, and every six hours.
- A popup offers the update. After they accept, the app downloads it and reloads.
  They stay signed in and keep changes that are not synchronized yet.
- If they cancel, they can update later in **Settings > App update**. Updates are
  optional, so some phones keep older screens for a while. Keep the backend working
  with the previous screens too.
- If the new screens do not start, the app returns to the previous version.

### Undo a bad update

Phones only accept a newer build, so publish the old code again as a new build: undo
the change in Git, then repeat steps 1 to 4.

## B. Release a new APK

1. Check `business_central_mobile/.env`. The normal app needs:

   ```sh
   APPLICATION_NETWORK_ENVIRONMENT=ONLINE
   ```

2. Raise `version` in `business_central_mobile/pubspec.yaml`, for example from
   `2.0.0+3` to `2.0.1+4`. The number after `+` must go up every time.

3. Put the latest portal screens in the app:

   ```bash
   cd business-central-portal && npm run build:mobile
   ```

4. Build the APK:

   ```bash
   cd business_central_mobile && flutter pub get && flutter build apk --release
   ```

   The file is `business_central_mobile/build/app/outputs/flutter-apk/app-release.apk`.
   For the Play Store, use `flutter build appbundle --release`. That file is
   `business_central_mobile/build/app/outputs/bundle/release/app-release.aab`.

5. Install it on a phone connected by USB, with USB debugging turned on:

   ```bash
   cd business_central_mobile && flutter install --release
   ```

6. Sign in and check **Settings > App update**. Then give the APK to your users.

**Back up the signing key:** `business_central_mobile/android/key.properties` and the
keystore file it names. Android only accepts an update signed with the same key.
Without it, users of a directly installed APK must uninstall the app first, which
deletes the data stored on the phone.

## C. Add a phone feature

1. Add the feature to the Flutter app and use it in the portal.
2. Raise these two numbers together, to the same value:
   - `NATIVE_API` in `business-central-portal/scripts/build-mobile.mjs`
   - `portalNativeApi` in
     `business_central_mobile/lib/core/bundle/portal_update_service.dart`
3. Release a new APK with the steps in B, and give it to users.
4. Send the screens with the steps in A when you are ready. Older apps then say that
   a new app is required instead of installing screens they cannot run.

From then on, phones with the older app get no more screen updates until they install
the new APK.

## Problems

| Problem | What to check |
|---|---|
| `Set SEAWEEDFS_FILER_URL and ...` | Create `.env.publish`; see One-time setup. |
| `the file server answered 401` | The token in `.env.publish` is wrong, or `Bearer ` is missing before it. |
| `portal_bundle.zip is missing` | Run `npm run build:mobile` first. |
| Another `Not published.` message | The file server may be busy or offline. Wait a few minutes and run `npm run publish:mobile` again. |
| The version page shows `"available":false` | Nothing is published yet, or you published less than a minute ago. |
| The version page shows `BUNDLE_STORAGE_UNAVAILABLE` | The backend cannot reach the file server. Check that server, and the two `SEAWEEDFS_` values in Render. |
| A phone says that it is up to date | It already has these screens, or its APK contains a newer build. |
| The App update page says that updates are not available | The app is older than 2.0.0 or was built as `FULLY_OFFLINE`. |
| A phone cannot check for updates | The free Render backend may be starting, which can take a minute. Try again. |
