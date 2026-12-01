import { toolActivitySummary } from '../../shared/vendor/reploid/agent/tool-activity.js';

/** Native disclosure keeps focus and expansion on the same element while the row updates. */
export function createToolActivityView(container) {
  const document = container.ownerDocument;
  const nodes = new Map();
  const preference = 'reploid:tool-activity-details';
  let openByDefault = false;
  try { openByDefault = document.defaultView.localStorage.getItem(preference) === 'true'; } catch { /* Optional preference. */ }
  const label = document.createElement('label');
  const toggle = document.createElement('input');
  toggle.type = 'checkbox';
  toggle.checked = openByDefault;
  label.append(toggle, ' Show tool details');
  container.append(label);
  toggle.onchange = () => {
    openByDefault = toggle.checked;
    try { document.defaultView.localStorage.setItem(preference, String(openByDefault)); } catch { /* Optional preference. */ }
    for (const item of nodes.values()) item.node.open = openByDefault;
  };

  return rows => {
    container.hidden = rows.length === 0;
    const next = new Set();
    let anchor = label;
    for (const row of rows) {
      next.add(row.activityId);
      let item = nodes.get(row.activityId);
      if (!item) {
        const node = document.createElement('details');
        const summary = document.createElement('summary');
        const detail = document.createElement('pre');
        node.dataset.toolActivityId = row.activityId;
        node.open = openByDefault;
        node.append(summary, detail);
        item = { node, summary, detail };
        nodes.set(row.activityId, item);
      }
      const summary = toolActivitySummary(row);
      const preview = row.output?.replace(/\s+/g, ' ').trim().slice(0, 100);
      const text = preview ? `${summary} · ${preview}` : summary;
      const detail = [row.args && `Arguments\n${row.args}`, row.output && `Output\n${row.output}`].filter(Boolean).join('\n\n');
      if (item.summary.textContent !== text) item.summary.textContent = text;
      if (item.detail.textContent !== detail) item.detail.textContent = detail;
      item.detail.hidden = !detail;
      if (anchor.nextSibling !== item.node) container.insertBefore(item.node, anchor.nextSibling);
      anchor = item.node;
    }
    for (const [id, item] of nodes) {
      if (!next.has(id)) { item.node.remove(); nodes.delete(id); }
    }
  };
}
