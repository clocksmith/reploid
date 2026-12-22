/** What `reploid help jobs` prints and the flags Tab completes, apart from the command so that neither loads it. */
export const JOBS_SUBCOMMANDS = Object.freeze(['id', 'provide', 'pair', 'submit', 'read', 'cancel']);
export const JOBS_FLAGS = Object.freeze(['--allow', '--host', '--port', '--model', '--input', '--public-input', '--provider', '--wait', '--state']);

// OWNER COPY PLACEHOLDER: replace before release.
export const jobsHelp = `npx reploid jobs <id|provide|pair|submit|read|cancel> [--state DIRECTORY]
Run signed jobs on another computer you paired with, directly, without replo.id. Both must be on one network.
  id                                   Print this computer's requester ID, for the other computer's --allow
  provide --allow REQUESTER_ID         Answer jobs from the named computers (repeat --allow) and print the pairing link
    [--host ADDRESS] [--port PORT]     The address they reach this computer at; kept for the next start (default: this computer only)
    [--model MODEL]                    Ctrl+C finishes the running job first; a second Ctrl+C stops at once
  pair LINK                            Save the computer a pairing link names, once it answers
  submit --input FILE --public-input   Send one job and wait for its ending. FILE holds {"input": {...}, "options": {...}}
    [--provider ID] [--model MODEL]    The other computer can read the input; --public-input says you accept that
                                       A protein-sequence job also needs a known answer to compare with: "reference": {...}, "comparison":
                                       {"rule": "numerical-tolerance", "absoluteTolerance": N, "relativeTolerance": N}
  read [JOB_ID] [--wait]               Print stored jobs; --wait reconnects and waits for the ending
  cancel JOB_ID                        Ask the other computer to stop a job and wait for its signed answer
Ctrl+C during submit leaves the job running there. State is kept under ~/.reploid/jobs.`;
