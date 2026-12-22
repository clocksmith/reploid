import { expect } from '@playwright/test';

/** The visible control for a destination: in the header on desktop, in the bottom bar on phones. Threads are in Chat. */
export async function workspaceControl(page, destination) {
  const control = view => page.locator(`[data-workspace-view="${view}"]:visible`);
  if (destination === 'threads' && !await page.locator('[data-chat-workspace][data-destination="chat"]').count()) await control('chat').click();
  return control(destination);
}

export async function navigateWorkspace(page, destination) {
  const control = await workspaceControl(page, destination);
  await control.click();
}

/** The part of Mesh that shows: its first screen ('network'), 'contribute' or 'devices'. */
export const expectComputersTab = (page, tab) =>
  expect(page.locator(`[data-computers-heading="${tab}"]:visible`)).toHaveCount(1);

/** Opens a part of Mesh as a visitor does: from the first screen, going back to it first when another part shows. */
export async function selectComputersTab(page, tab) {
  const heading = page.locator('[data-computers-heading]:visible');
  await heading.waitFor();
  const shown = await heading.getAttribute('data-computers-heading');
  if (shown === tab) return;
  const link = part => page.locator(`[data-computers] [data-computers-tab="${part}"]:visible`);
  if (shown !== 'network') await link('network').click();
  if (tab !== 'network') await link(tab).click();
  await expectComputersTab(page, tab);
}
