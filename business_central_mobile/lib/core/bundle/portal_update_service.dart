import 'dart:convert';
import 'dart:io';
import 'dart:isolate';
import 'dart:typed_data';

import 'package:archive/archive.dart';
import 'package:crypto/crypto.dart';
import 'package:dio/dio.dart';

import 'portal_bundle_manager.dart';

/// Level of the native bridges this app offers the portal. Raise together with
/// NATIVE_API in the portal's scripts/build-mobile.mjs when a portal release
/// needs a new native capability; older apps then refuse that update.
const portalNativeApi = 1;

/// The message is a stable code that the portal translates.
class PortalUpdateException implements Exception {
  const PortalUpdateException(this.code);
  final String code;
  @override
  String toString() => code;
}

class PortalBundle {
  const PortalBundle({
    required this.version,
    required this.release,
    required this.builtAt,
  });

  factory PortalBundle.fromJson(Map<String, dynamic> json) => PortalBundle(
    version: json['version']?.toString() ?? '',
    release: json['release']?.toString() ?? '',
    builtAt: (json['built_at'] as num?)?.toInt() ?? 0,
  );

  /// SHA-256 of the bundle's files, which also names its directory.
  final String version;
  final String release;
  final int builtAt;

  Map<String, Object?> toJson() => {
    'version': version,
    'release': release,
    'built_at': builtAt,
  };
}

/// Replaces the packaged portal with a newer one downloaded from the backend,
/// without installing a new application. Business data is never touched.
///
/// A new bundle stays on trial until its screens report that they started.
/// Otherwise the previous bundle comes back.
class PortalUpdateService {
  PortalUpdateService({
    required this.root,
    required this.packaged,
    required this.manager,
    Dio? dio,
  }) : _dio = dio ?? Dio();

  static const _maxTrialLaunches = 2;
  static const _maxDownloadBytes = 200 * 1024 * 1024;
  static final _versionPattern = RegExp(r'^[0-9a-f]{64}$');

  /// Holds one directory per bundle version.
  final Directory root;
  final PortalBundle packaged;
  final PortalBundleManager manager;
  final Dio _dio;

  late PortalBundle _current = packaged;
  PortalBundle? _previous;
  bool _onTrial = false;
  int _trialLaunches = 0;
  String? _failedVersion;
  bool _installing = false;

  PortalBundle get current => _current;
  bool get onTrial => _onTrial;

  Directory directoryOf(PortalBundle bundle) =>
      Directory('${root.path}/${bundle.version}');
  File get _stateFile => File('${root.path}/update.json');

  /// Chooses what to open at launch and counts trial launches, so a bundle that
  /// takes the whole app down is also abandoned.
  Future<Directory> selectForLaunch() async {
    await _readState();
    if (_current.version != packaged.version) {
      if (!await _usable(_current)) {
        // Covers an application update that ships a newer portal.
        await _restorePrevious();
      } else if (_onTrial && _trialLaunches >= _maxTrialLaunches) {
        _failedVersion = _current.version;
        await _restorePrevious();
      } else if (_onTrial) {
        _trialLaunches++;
      }
    }
    await _writeState();
    await _removeUnused();
    return directoryOf(_current);
  }

  Future<Map<String, Object?>> check() async {
    final remote = await manager.checkVersion();
    if (remote == null) throw const PortalUpdateException('offline');
    return _describe(remote);
  }

  Map<String, Object?> _describe(Map<String, dynamic> remote) {
    final latest = PortalBundle.fromJson(remote);
    final nativeApi = (remote['native_api'] as num?)?.toInt() ?? 0;
    final newer =
        remote['available'] == true &&
        nativeApi > 0 &&
        _versionPattern.hasMatch(latest.version) &&
        latest.version != _current.version &&
        latest.builtAt > _current.builtAt;
    return {
      'status': !newer
          ? 'current'
          : nativeApi > portalNativeApi
          ? 'app_required'
          : 'available',
      'current': _current.toJson(),
      if (newer)
        'latest': {
          ...latest.toJson(),
          'size_bytes': (remote['size_bytes'] as num?)?.toInt() ?? 0,
          'notes': remote['notes']?.toString() ?? '',
          'failed_before': latest.version == _failedVersion,
        },
    };
  }

  /// Downloads, verifies and starts serving the latest bundle. The caller then
  /// reloads the portal. Until the last step the running bundle is unchanged.
  Future<void> install({void Function(double progress)? onProgress}) async {
    if (_installing) throw const PortalUpdateException('busy');
    _installing = true;
    final download = File('${root.path}/.update-download.zip');
    final staging = Directory('${root.path}/.update-staging');
    try {
      final remote = await manager.checkVersion();
      if (remote == null) throw const PortalUpdateException('offline');
      if (_describe(remote)['status'] != 'available') {
        throw const PortalUpdateException('unavailable');
      }
      final next = PortalBundle.fromJson(remote);
      final expectedSize = (remote['size_bytes'] as num?)?.toInt() ?? 0;
      final expectedHash = remote['sha256']?.toString() ?? '';
      if (expectedSize <= 0 || expectedSize > _maxDownloadBytes) {
        throw const PortalUpdateException('invalid');
      }
      await _download(download, expectedSize, onProgress);
      if (await staging.exists()) await staging.delete(recursive: true);
      final zipPath = download.path;
      final stagingPath = staging.path;
      final version = next.version;
      await Isolate.run(
        () => _unpack(zipPath, stagingPath, expectedHash, version),
      );
      final target = directoryOf(next);
      if (await target.exists()) await target.delete(recursive: true);
      await staging.rename(target.path);

      _previous = _current;
      _current = next;
      _onTrial = true;
      _trialLaunches = 0;
      _failedVersion = null;
      await _writeState();
      manager.serveFrom(target);
    } on PortalUpdateException {
      rethrow;
    } on Object {
      throw const PortalUpdateException('failed');
    } finally {
      _installing = false;
      if (await download.exists()) await download.delete();
      if (await staging.exists()) await staging.delete(recursive: true);
    }
  }

  Future<void> _download(
    File target,
    int expectedSize,
    void Function(double progress)? onProgress,
  ) async {
    final cancel = CancelToken();
    var reported = -1;
    try {
      // The address is fixed: the response never decides where code comes from.
      await _dio.download(
        manager.downloadUrl,
        target.path,
        cancelToken: cancel,
        onReceiveProgress: (received, _) {
          if (received > expectedSize) return cancel.cancel();
          final percent = received * 100 ~/ expectedSize;
          if (percent == reported) return;
          reported = percent;
          onProgress?.call(received / expectedSize);
        },
      );
    } on DioException catch (error) {
      throw PortalUpdateException(
        error.type == DioExceptionType.cancel ? 'invalid' : 'offline',
      );
    }
  }

  /// The new screens started, so the update is kept.
  Future<void> confirm() async {
    if (!_onTrial) return;
    _onTrial = false;
    _trialLaunches = 0;
    _previous = null;
    await _writeState();
    await _removeUnused();
  }

  /// Returns true when a bundle on trial was replaced and needs a reload.
  Future<bool> rollBack() async {
    if (!_onTrial) return false;
    _failedVersion = _current.version;
    await _restorePrevious();
    await _writeState();
    manager.serveFrom(directoryOf(_current));
    return true;
  }

  Future<void> _restorePrevious() async {
    final previous = _previous;
    _current = previous != null && await _usable(previous)
        ? previous
        : packaged;
    _previous = null;
    _onTrial = false;
    _trialLaunches = 0;
  }

  Future<bool> _usable(PortalBundle bundle) async =>
      _versionPattern.hasMatch(bundle.version) &&
      bundle.builtAt > packaged.builtAt &&
      await File('${directoryOf(bundle).path}/index.html').exists();

  Future<void> _readState() async {
    try {
      final state =
          jsonDecode(await _stateFile.readAsString()) as Map<String, dynamic>;
      PortalBundle? bundle(String key) => state[key] is Map<String, dynamic>
          ? PortalBundle.fromJson(state[key] as Map<String, dynamic>)
          : null;
      _current = bundle('current') ?? packaged;
      _previous = bundle('previous');
      _onTrial = state['on_trial'] == true;
      _trialLaunches = (state['trial_launches'] as num?)?.toInt() ?? 0;
      _failedVersion = state['failed_version'] as String?;
    } on Object {
      // Missing or damaged state always leaves the packaged portal.
      _current = packaged;
    }
  }

  Future<void> _writeState() async {
    final temporary = File('${_stateFile.path}.tmp');
    await temporary.writeAsString(
      jsonEncode({
        if (_current.version != packaged.version) 'current': _current.toJson(),
        if (_previous != null) 'previous': _previous!.toJson(),
        'on_trial': _onTrial,
        'trial_launches': _trialLaunches,
        'failed_version': _failedVersion,
      }),
      flush: true,
    );
    await temporary.rename(_stateFile.path);
  }

  Future<void> _removeUnused() async {
    final keep = {packaged.version, _current.version, _previous?.version};
    try {
      await for (final entry in root.list()) {
        final name = entry.uri.pathSegments.lastWhere((part) => part != '');
        final unusedBundle =
            entry is Directory &&
            _versionPattern.hasMatch(name) &&
            !keep.contains(name);
        if (unusedBundle || name.startsWith('.update-')) {
          await entry.delete(recursive: true);
        }
      }
    } on FileSystemException {
      // Leftover files only use space; the next launch tries again.
    }
  }
}

/// Runs in its own isolate so the screen stays responsive. Writes only files
/// whose combined hash is the announced version.
void _unpack(
  String zipPath,
  String target,
  String expectedHash,
  String expectedVersion,
) {
  const invalid = PortalUpdateException('invalid');
  final bytes = File(zipPath).readAsBytesSync();
  if (sha256.convert(bytes).toString() != expectedHash) throw invalid;
  final archive = ZipDecoder().decodeBytes(bytes);
  final manifestBytes = archive.findFile('manifest.json')?.readBytes();
  if (manifestBytes == null) throw invalid;
  final manifest =
      jsonDecode(utf8.decode(manifestBytes)) as Map<String, dynamic>;
  final names = (manifest['files'] as List).cast<String>();
  if (!names.contains('index.html')) throw invalid;
  final content = BytesBuilder(copy: false);
  for (final name in names) {
    if (name.startsWith('/') || name.contains('..') || name.contains('\\')) {
      throw invalid;
    }
    final data = archive.findFile(name)?.readBytes();
    if (data == null) throw invalid;
    content
      ..add(utf8.encode(name))
      ..add(data);
    File('$target/$name')
      ..parent.createSync(recursive: true)
      ..writeAsBytesSync(data, flush: true);
  }
  if (sha256.convert(content.takeBytes()).toString() != expectedVersion) {
    throw invalid;
  }
  File('$target/manifest.json').writeAsBytesSync(manifestBytes, flush: true);
}
