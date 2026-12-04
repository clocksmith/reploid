import type { Scope } from '@reploid/poolday-dom';
import { createAskServices } from '../../features/ask/infrastructure/hostAsk';
import { AskPage } from '../../features/ask/presentation/AskPage';

/** /ask: "Run a model" over this page's one run controller, which lives as long as the page. */
export function AskRoute(scope: Scope): HTMLElement {
  const services = createAskServices();
  return AskPage({ services }, scope);
}
