import type { Scope } from '@reploid/poolday-dom';
import { createRoomServices } from '../../features/rooms/infrastructure/hostRooms';
import { RoomPage } from '../../features/rooms/presentation/RoomPage';

/** /room-1: its page over this browser's records, created while mounted and disposed with it. */
export function RoomRoute(scope: Scope): HTMLElement {
  const services = createRoomServices();
  scope.onCleanup(() => services.dispose());
  return RoomPage({ services }, scope);
}
