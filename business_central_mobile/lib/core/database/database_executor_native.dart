import 'dart:io';

import 'package:drift/drift.dart';
import 'package:drift/native.dart';
import 'package:path/path.dart' as p;
import 'package:path_provider/path_provider.dart';

QueryExecutor openDatabaseExecutor({String? encryptionKey}) {
  return DatabaseConnection.delayed(
    Future(() async {
      final directory = await getApplicationDocumentsDirectory();
      final databasePath = p.join(
        directory.path,
        'business_central_mobile.sqlite',
      );

      return NativeDatabase.createBackgroundConnection(
        File(databasePath),
        setup: (rawDatabase) {
          // A closing app can briefly still hold the file when it is reopened.
          rawDatabase.execute('PRAGMA busy_timeout = 10000;');
          rawDatabase.execute('PRAGMA foreign_keys = ON;');
          // Saves need fewer disk writes and no longer block reads. The default
          // synchronous mode stays, so a confirmed sale survives a power loss.
          rawDatabase.execute('PRAGMA journal_mode = WAL;');
        },
      );
    }),
  );
}
