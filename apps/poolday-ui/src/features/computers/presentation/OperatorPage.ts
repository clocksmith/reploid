import type { Scope } from '@reploid/poolday-dom';
import { Page, Section, Stack, Text, createScopedSlot, createStoreBinding } from '@reploid/poolday-ui';
import { computers as t } from '../../../l10n/computers';
import type { ComputersServices } from '../domain/services';
import { createSpecializedJobs } from './SpecializedJobs';

type Props = { readonly services: ComputersServices };

/**
 * /operator: the tools for someone who runs computers for others, kept out of the asker's Chat,
 * Computers and Settings (apps/poolday-ui/intent.json, "Who it is for").
 */
export function OperatorPage({ services }: Props, scope: Scope): HTMLElement {
  const jobsSlot = createScopedSlot(scope);
  const unavailable = Text({ variant: 'small', muted: true, data: { 'data-operator-jobs-unavailable': true }, children: t.operator.jobsUnavailable });
  const jobs = Section({ title: t.specialized.title, children: Stack({ gap: 'md', data: { 'data-specialized-jobs': true }, children: [jobsSlot.element, unavailable] }) });
  const statement = Section({
    title: t.operator.statementTitle,
    children: Text({
      variant: 'small',
      data: { 'data-operator-statement': true },
      children: [`${t.account.statementHelp} `, Text({ as: 'code', variant: 'caption', mono: true, children: t.account.statementCommand }), '.'],
    }),
  });
  const sync = (): void => {
    const available = services.getView().specialized;
    unavailable.hidden = available;
    if (available) jobsSlot.show('jobs', (child) => createSpecializedJobs(child, services));
    else jobsSlot.clear();
  };
  createStoreBinding<ComputersServices>(scope, sync)(services);
  return Page({
    title: t.operator.title,
    description: t.operator.description,
    headingData: { 'data-pool-page-heading': true },
    data: { 'data-route-page-content': 'operator' },
    children: [jobs, statement],
  });
}
