// Rebuilding the chat repository inside one session, as a network preference
// change does, must not lose the latest exchange. The old repository writes
// its conversations as it closes; the replacement must not read the archive
// until that write is on disk.
import 'dart:async';
import 'dart:typed_data';

import 'package:core/core.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:reploid_mobile/app/providers.dart';
import 'package:reploid_mobile/features/chat/domain/chat.dart';
import 'package:reploid_mobile/features/chat/infrastructure/memory_network.dart';
import 'package:reploid_mobile/infrastructure/device_stores.dart';
import 'package:reploid_mobile/infrastructure/reploid_api/identity.dart';

const _fast = Duration(milliseconds: 2);

/// A file store whose writes wait while [gate] is set, like a slow disk.
final class _SlowFiles implements FileStore {
  final _files = MemoryFileStore();
  Completer<void>? gate;
  int reads = 0;
  int heldWrites = 0;

  @override
  Future<Uint8List?> read(String name) async {
    reads++;
    return _files.read(name);
  }

  @override
  Future<void> write(String name, List<int> bytes) async {
    final held = gate;
    if (held != null) {
      heldWrites++;
      await held.future;
    }
    await _files.write(name, bytes);
  }

  @override
  Future<void> delete(String name) => _files.delete(name);
}

/// Lets the test switch networks the way Settings does, including to a room
/// that is not configured yet (which keeps the synthetic network).
class _Preference extends NetworkPreferenceController {
  void force(NetworkPreference next) => state = next;
}

void main() {
  test(
    'a network change waits for the old repository to save before restoring',
    () async {
      final identity = await SigningIdentity.generate();
      final coordinator = SessionCoordinator();
      addTearDown(coordinator.dispose);
      await coordinator.activate(SessionIdentity(identity.peerId));
      final files = _SlowFiles();
      addTearDown(() {
        final gate = files.gate;
        if (gate != null && !gate.isCompleted) gate.complete();
      });
      final secrets = MemorySecretStore();
      final container = ProviderContainer(
        overrides: [
          sessionCoordinatorProvider.overrideWithValue(coordinator),
          secretStoreProvider.overrideWithValue(secrets),
          fileStoreProvider.overrideWithValue(files),
          memoryNetworkProvider.overrideWithValue(
            MemoryNetwork(latency: _fast, chunkDelay: _fast),
          ),
          networkPreferenceProvider.overrideWith(_Preference.new),
          chatRepositoryProvider.overrideWith(createChatRepository),
        ],
      );
      addTearDown(container.dispose);
      container.read(deviceIdentityProvider).current = identity;
      container.listen(chatRepositoryProvider, (_, _) {});

      final first = container.read(chatRepositoryProvider)!;
      await first.watchNetwork().firstWhere(
        (n) => n.status == NetworkStatus.online,
      );
      await pumpEventQueue();

      // From here every write is slow.
      files.gate = Completer<void>();
      final id = first.create();
      first.selectModel(id, MemoryNetwork.smallModel);
      await first.send(id, 'Remember this');
      final sent = (await first.watch(id).first).conversation!;
      expect(sent.turns.last.phase, AnswerPhase.complete);
      final readsBefore = files.reads;

      (container.read(networkPreferenceProvider.notifier) as _Preference).force(
        const NetworkPreference(mode: NetworkMode.room),
      );
      final second = container.read(chatRepositoryProvider)!;
      expect(identical(first, second), isFalse);
      await pumpEventQueue();
      expect(files.heldWrites, greaterThan(0));
      expect(
        files.reads,
        readsBefore,
        reason: 'the replacement read the archive before the old one saved',
      );

      files.gate!.complete();
      files.gate = null;
      final restored = await second
          .watch(id)
          .firstWhere((r) => (r.conversation?.turns.length ?? 0) == 2)
          .timeout(const Duration(seconds: 5));
      expect(restored.conversation!.turns.last.text, sent.turns.last.text);
    },
  );
}
