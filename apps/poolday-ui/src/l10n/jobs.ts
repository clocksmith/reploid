/** The Jobs page's fixed labels; each job's words come from this browser's own records. The owner approved `scope` on 2026-12-22. OWNER COPY PLACEHOLDER: `empty`, `unread` and `about`. */
export const jobs = {
  title: 'Jobs',
  running: 'Running',
  recent: 'Recent',
  scope: 'This browser only. Other computers and servers keep their own.',
  empty: 'No jobs in this browser yet.',
  unread: 'This browser\u2019s jobs can\u2019t be read here.',
  ask: 'Ask a question',
  history: 'History',
  about: 'Questions asked in this browser and requests it answered for others. Checks and jobs started from a command line stay on the computer that ran them.',
  open: (title: string, status: string, time: string) => [title, status, time].filter(Boolean).join(', '),
} as const;
