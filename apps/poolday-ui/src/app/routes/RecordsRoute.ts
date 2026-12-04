import type { Scope } from '@reploid/poolday-dom';
import { createRecordsServices } from '../../features/records/infrastructure/hostRecords';
import { RecordsPage } from '../../features/records/presentation/RecordsPage';

/** /records, also /history: its page over this browser's records, created while mounted and disposed with it. */
export function RecordsRoute(scope: Scope): HTMLElement {
  const services = createRecordsServices();
  scope.onCleanup(() => services.dispose());
  return RecordsPage({ services }, scope);
}
