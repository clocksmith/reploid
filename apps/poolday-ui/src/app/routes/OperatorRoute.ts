import type { Scope } from '@reploid/poolday-dom';
import { createComputersServices } from '../../features/computers/infrastructure/hostComputers';
import { OperatorPage } from '../../features/computers/presentation/OperatorPage';
import type { OpenedProduct } from '../../features/shell/infrastructure/productHost';
import { own } from '../services';

/** /operator: operator tools over the same Computers services, created while mounted and disposed with it. */
export function OperatorRoute({ product }: { readonly product: OpenedProduct }, scope: Scope): HTMLElement {
  return OperatorPage({ services: own(scope, () => createComputersServices(product)) }, scope);
}
