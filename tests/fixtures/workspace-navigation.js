/** Use the visible destination, opening the phone's navigation first. Desktop links stay in their rail. */
export async function workspaceControl(page, destination) {
  const selector = `[data-workspace-view="${destination}"]:visible`;
  if (!await page.evaluate(() => window.matchMedia('(max-width: 760px)').matches)) return page.locator(selector);
  // The workspace has one drawer: threads, then Computers and Settings. A specialist page has only a menu.
  if (!await page.locator('[data-route-page]').count()) {
    const drawer = page.locator('[data-threads-dialog]:not([hidden])');
    const inDrawer = destination === 'computers' || destination === 'settings';
    if (inDrawer && !await drawer.isVisible()) await page.locator('[data-workspace-menu]').click();
    return inDrawer ? drawer.locator(selector) : page.locator(selector);
  }
  const panel = page.locator('[popover]:popover-open').filter({ has: page.locator('[data-workspace-view="chat"]') });
  if (!await panel.isVisible()) await page.getByRole('button', { name: 'Menu', exact: true }).click();
  return panel.locator(selector);
}

export async function navigateWorkspace(page, destination) {
  const control = await workspaceControl(page, destination);
  await control.click();
}

/** Use the same on-page controls as a visitor, including when the address opened a particular tab. */
export async function selectComputersTab(page, tab) {
  await page.locator(`[data-computers-tabs] input[value="${tab}"]`).check();
}
