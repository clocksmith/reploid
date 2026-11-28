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

/** The desktop rail clears the content on the left. On phones, the Menu button occupies a header above it. */
export function workspaceNavigationIssue({ navigation, content, menu, viewport }) {
  if (rectanglesOverlap(navigation, content)) return 'navigation overlaps the main column';
  if (viewport.width > 760) return navigation.right <= content.left + 1 ? null : 'desktop navigation is not beside the main column';
  if (navigation.bottom > content.top + 1) return 'phone header is not above the main column';
  if (!menu || !rectanglesOverlap(navigation, menu)) return 'phone Menu button is missing from the header';
  const width = menu.right - menu.left, height = menu.bottom - menu.top;
  if (menu.left < 0 || menu.top < 0 || menu.right > viewport.width + 1 || menu.bottom > viewport.height + 1
    || menu.top < navigation.top - 1 || menu.bottom > navigation.bottom + 1 || menu.left < navigation.left - 1
    || menu.left - navigation.left > width || menu.top > height) return 'phone Menu button is not at the top left';
  return null;
}
