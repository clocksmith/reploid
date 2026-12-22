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

/** Navigation is a header above the content; on phones the destinations are a bar below it, along the bottom edge. */
export function workspaceNavigationIssue({ navigation, content, tabs, viewport }) {
  const phone = viewport.width <= 760;
  if (rectanglesOverlap(navigation, content)) return 'navigation overlaps the main column';
  if (navigation.bottom > content.top + 1) return `${phone ? 'phone' : 'desktop'} header is not above the main column`;
  if (navigation.top >= viewport.height / 4) return `${phone ? 'phone' : 'desktop'} header is not at the top`;
  if (!phone) return tabs ? 'desktop shows the phone bottom bar' : null;
  if (!tabs) return 'phone bottom bar is missing';
  if (rectanglesOverlap(tabs, content) || tabs.top < content.bottom - 1) return 'phone bottom bar is not below the main column';
  if (Math.abs(tabs.bottom - viewport.height) > 1 || tabs.left > 1 || tabs.right < viewport.width - 1) return 'phone bottom bar does not lie along the bottom edge';
  return tabs.bottom - tabs.top < 44 ? 'phone bottom bar is too short to press' : null;
}
