/** Navigation and content must not overlap in either horizontal or vertical layouts. */
export function rectanglesOverlap(first, second) {
  for (const rectangle of [first, second]) {
    if (!rectangle || ['left', 'right', 'top', 'bottom'].some((key) => !Number.isFinite(rectangle[key]))
      || rectangle.right <= rectangle.left || rectangle.bottom <= rectangle.top) {
      throw new Error('Layout verification requires visible, finite rectangles');
    }
  }
  return first.left < second.right && second.left < first.right
    && first.top < second.bottom && second.top < first.bottom;
}

/** Navigation is a header above the content: destination links on desktop, the Menu button on phones. */
export function workspaceNavigationIssue({ navigation, content, menu, viewport }) {
  if (rectanglesOverlap(navigation, content)) return 'navigation overlaps the main column';
  if (navigation.bottom > content.top + 1) return `${viewport.width > 760 ? 'desktop' : 'phone'} header is not above the main column`;
  if (viewport.width > 760) return navigation.top < viewport.height / 4 ? null : 'desktop header is not at the top';
  if (!menu || !rectanglesOverlap(navigation, menu)) return 'phone Menu button is missing from the header';
  const width = menu.right - menu.left, height = menu.bottom - menu.top;
  if (menu.left < 0 || menu.top < 0 || menu.right > viewport.width + 1 || menu.bottom > viewport.height + 1
    || menu.top < navigation.top - 1 || menu.bottom > navigation.bottom + 1 || menu.left < navigation.left - 1
    || menu.left - navigation.left > width || menu.top > height) return 'phone Menu button is not at the top left';
  return null;
}
