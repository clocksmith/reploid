/** Use the visible destination, opening the phone's navigation first. Desktop links stay in their rail. */
export async function workspaceControl(page, destination) {
  const selector = `[data-workspace-view="${destination}"]:visible`;
  if (!await page.evaluate(() => window.matchMedia('(max-width: 760px)').matches)) return page.locator(selector);
  // Threads is in the Chat header; from another page, Chat comes first.
  if (destination === 'threads') return page.locator(selector);
  const panel = page.locator('[popover]:popover-open').filter({ has: page.locator('[data-workspace-view="chat"]') });
  if (!await panel.isVisible()) await page.getByRole('button', { name: 'Menu', exact: true }).click();
  return panel.locator(selector);
}

export async function navigateWorkspace(page, destination) {
  const control = await workspaceControl(page, destination);
  await control.click();
}
