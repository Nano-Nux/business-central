import 'dart:convert';
import 'dart:typed_data';

import 'package:crypto/crypto.dart';
import 'package:dio/dio.dart';

import '../database/app_database.dart';
import '../database/local_backup_service.dart';
import '../database/local_encrypted_backup_service.dart';

/// Stores encrypted backups with the merchant's server. The backup password
/// never leaves the device, so the server cannot read the business data.
class CloudBackupService {
  CloudBackupService({required this.database, required this.baseUri, Dio? dio})
    : _dio = dio ?? Dio();

  final AppDatabase database;
  final Uri baseUri;
  final Dio _dio;

  String get _normalizedBaseUrl =>
      baseUri.toString().replaceFirst(RegExp(r'/$'), '');

  Future<Map<String, dynamic>> uploadBackup({
    required String merchantId,
    required String deviceId,
    required String authToken,
    required String password,
  }) async {
    final payloadJson = await LocalEncryptedBackupService(
      database,
    ).exportMerchant(merchantId: merchantId, password: password);
    final bytes = utf8.encode(payloadJson);
    final checksum = sha256.convert(bytes).toString();

    final timestamp = DateTime.now().toUtc().toIso8601String().replaceAll(
      RegExp(r'[:.-]'),
      '_',
    );
    final filename = 'backup_${merchantId}_$timestamp.json';

    final formData = FormData.fromMap({
      'file': MultipartFile.fromBytes(bytes, filename: filename),
    });

    final response = await _dio.post<Map<String, dynamic>>(
      '$_normalizedBaseUrl/merchants/$merchantId/backups',
      data: formData,
      options: Options(
        headers: {
          'Authorization': 'Bearer $authToken',
          'X-Device-ID': deviceId,
          'X-Backup-Checksum': checksum,
        },
      ),
    );

    return Map<String, dynamic>.from(response.data?['data'] as Map? ?? {});
  }

  Future<Map<String, dynamic>?> getLatestBackupMetadata({
    required String merchantId,
    required String authToken,
  }) async {
    // The list is newest first; `/backups/latest` streams the file itself.
    final response = await _dio.get<Map<String, dynamic>>(
      '$_normalizedBaseUrl/merchants/$merchantId/backups',
      options: Options(headers: {'Authorization': 'Bearer $authToken'}),
    );
    final backups = response.data?['data'] as List? ?? const [];
    if (backups.isEmpty) return null;
    return Map<String, dynamic>.from(backups.first as Map);
  }

  Future<bool> restoreLatestBackup({
    required String merchantId,
    required String authToken,
    required String password,
  }) async {
    final meta = await getLatestBackupMetadata(
      merchantId: merchantId,
      authToken: authToken,
    );
    if (meta == null || meta['id'] == null) {
      throw const LocalBackupException(
        'No cloud backups found for this merchant.',
      );
    }

    final backupId = meta['id'].toString();
    final expectedChecksum = meta['sha256_checksum']?.toString();

    final downloadResponse = await _dio.get<List<int>>(
      '$_normalizedBaseUrl/merchants/$merchantId/backups/$backupId/download',
      options: Options(
        headers: {'Authorization': 'Bearer $authToken'},
        responseType: ResponseType.bytes,
      ),
    );

    final bytes = Uint8List.fromList(downloadResponse.data ?? []);
    if (expectedChecksum != null && expectedChecksum.isNotEmpty) {
      final actualChecksum = sha256.convert(bytes).toString();
      if (actualChecksum.toLowerCase() != expectedChecksum.toLowerCase()) {
        throw const LocalBackupException(
          'The downloaded backup is damaged. Try again.',
        );
      }
    }

    final payloadJson = utf8.decode(bytes);
    await LocalEncryptedBackupService(database).restoreMerchant(
      merchantId: merchantId,
      password: password,
      payload: payloadJson,
    );

    return true;
  }
}
