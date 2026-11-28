import { describe, expect, it } from 'vitest';
import { rectanglesOverlap, workspaceNavigationIssue } from '../../scripts/deploy-surface-layout.js';

describe('deployment navigation clearance', () => {
  const header = { left: 0, right: 1440, top: 0, bottom: 92 };
  const sidebar = { left: 0, right: 80, top: 0, bottom: 900 };
  it('accepts centered content below the current full-width header', () => {
    expect(rectanglesOverlap(header, { left: 405, right: 1035, top: 100, bottom: 900 })).toBe(false);
  });
  it('accepts content to the right of a sidebar', () => {
    expect(rectanglesOverlap(sidebar, { left: 80, right: 1400, top: 0, bottom: 900 })).toBe(false);
  });
  it('rejects content under a header even when horizontally centered', () => {
    expect(rectanglesOverlap(header, { left: 405, right: 1035, top: 91, bottom: 900 })).toBe(true);
  });
  it('rejects the original sidebar overlap regression', () => {
    expect(rectanglesOverlap(sidebar, { left: 79, right: 1400, top: 100, bottom: 900 })).toBe(true);
  });
  it('accepts touching edges without accepting a real intersection', () => {
    expect(rectanglesOverlap(header, { left: 0, right: 1440, top: 92, bottom: 900 })).toBe(false);
    expect(rectanglesOverlap(header, header)).toBe(true);
  });
  it('fails closed on missing, non-finite or invisible measurements', () => {
    for (const invalid of [null, {}, { ...header, top: NaN }, { ...header, bottom: 0 }]) {
      expect(() => rectanglesOverlap(header, invalid)).toThrow(/visible, finite/);
      expect(() => rectanglesOverlap(invalid, header)).toThrow(/visible, finite/);
    }
  });
});

describe('desktop release layout', () => {
  const viewport = { width: 1440, height: 900 };
  const content = { left: 16, top: 86, right: 1424, bottom: 884 };
  const issue = (navigation) => workspaceNavigationIssue({ navigation, content, menu: undefined, viewport });
  it('accepts a header above the main column', () => expect(issue({ left: 16, top: 16, right: 1424, bottom: 70 })).toBeNull());
  it('rejects a side rail, an overlapping header and a bottom dock', () => {
    expect(issue({ left: 0, top: 16, right: 16, bottom: 884 })).toContain('above');
    expect(issue({ left: 16, top: 16, right: 1424, bottom: 100 })).toContain('overlaps');
    expect(issue({ left: 16, top: 886, right: 1424, bottom: 900 })).toContain('above');
  });
});

describe('phone release layout', () => {
  const header = { left: 8, top: 8, right: 382, bottom: 58 };
  const content = { left: 8, top: 60, right: 382, bottom: 840 };
  const menu = { left: 12, top: 12, right: 56, bottom: 56 };
  const viewport = { width: 390, height: 844 };
  const issue = (navigation, button = menu) => workspaceNavigationIssue({ navigation, content, menu: button, viewport });
  it('accepts a top-left Menu with the main column below', () => expect(issue(header)).toBeNull());
  it('rejects a non-overlapping bottom dock', () => expect(issue({ ...header, top: 840, bottom: 844 })).toContain('above'));
  it('rejects a hidden or right-aligned Menu', () => {
    expect(issue(header, null)).toContain('missing');
    expect(issue(header, { ...menu, left: 314, right: 358 })).toContain('top left');
  });
});
