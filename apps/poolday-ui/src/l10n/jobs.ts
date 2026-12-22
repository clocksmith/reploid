/** The Jobs page's fixed labels; each job's words come from this browser's own records. */
export const jobs = {
  title: 'Jobs',
  running: 'Running',
  recent: 'Recent',
  empty: 'No jobs yet.',
  ask: 'Ask a question',
  history: 'History',
  about: 'Questions asked in this browser and requests it answered for others. Checks and jobs started from a command line stay on the computer that ran them.',
  open: (title: string, status: string, time: string) => [title, status, time].filter(Boolean).join(', '),
} as const;
