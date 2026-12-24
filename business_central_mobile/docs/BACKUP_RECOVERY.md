# Mobile backup and recovery

FULLY_OFFLINE stores the business data only on the device. **If the device is lost
and there is no backup file, the data is lost.** Export regularly and keep the file
and its password somewhere else. Nobody can open the file without the password.

## Export

Settings > Device backup exports a password-encrypted file through the share sheet
(owner only, at least 12 characters). It contains the business data, the names and
roles of the people, and the audit history. It never contains sign-in passwords or
sessions.

## Restore on a new device

1. Install the app on a device without a workspace.
2. On the first screen choose **Restore from a backup**.
3. Enter the backup password and a new owner email and password, then pick the file.

Everything is restored in one transaction; after an error the device stays empty.
The owner keeps the same member record, so history still names the right person.
Staff accounts are restored inactive until the owner gives them a new password.

## Limits

- Restore needs an empty installation. It cannot roll back a device in use: merging
  could leave newer stock and cost records behind.
- Accepted backups have schema version 27 up to the version of the app. An
  older file is refused with an explanation.
- The file picker and share sheet still need a check on a real device.
- `CloudBackupService` uploads and restores the same encrypted file, but no screen
  calls it. ONLINE data is stored on the server and needs server backups.
