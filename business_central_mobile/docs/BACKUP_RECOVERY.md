# Mobile backup and recovery

FULLY_OFFLINE stores the authoritative business data on the device. Settings >
Device backup exports a password-protected encrypted operational snapshot through
the share sheet. Physical-device file-sheet acceptance is pending. The snapshot
excludes credentials, identities, membership and role assignments, and sessions.
It retains audit actor membership IDs, but not the historical identities needed
to interpret them on a replacement device.

There is no supported restore or new-device recovery UI. The low-level restore
merges into an existing merchant and must not be used for rollback: records
created after the snapshot, including stock and FIFO data, can remain. An empty
replacement-device import is also not yet safe: the snapshot cannot reconstruct
historical attribution and canonical records may contain identity references.

A replacement snapshot format and recovery flow must preserve non-secret
historical attribution, validate all references and tenant scope, and define a
policy for older snapshots. Recovery must authenticate the encrypted snapshot,
require explicit owner confirmation and new credentials, reject a nonempty
destination, and commit merchant, identity and all restored data atomically.
Device tests must cover selection, wrong passwords, rollback and upgrade paths.
The export format should remain readable; do not silently discard audit or cost
lineage or expose the existing merge as replacement recovery.

ONLINE cloud backup is not wired to the application. Its prototype exports
plaintext native SQLite data, does not represent the hosted portal's IndexedDB
state, uses a multipart field inconsistent with the backend contract, and uses
the same unsafe merge on restore. It is not a disaster-recovery workflow.
