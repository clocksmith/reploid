/** What `reploid help checks` prints and the flags Tab completes, apart from the command so that neither loads it. */
export const CHECKS_SUBCOMMANDS = Object.freeze(['id', 'provide', 'pair', 'computers', 'run', 'browser', 'read', 'cancel', 'verify']);
export const CHECKS_FLAGS = Object.freeze(['--allow', '--host', '--port', '--suites', '--repo', '--commit', '--suite', '--need', '--minutes', '--wait', '--resume', '--expect', '--logs', '--state']);

// OWNER COPY PLACEHOLDER: replace before release.
export const checksHelp = `npx reploid checks <id|provide|pair|computers|run|browser|read|cancel|verify> [--state DIRECTORY]
Test one commit on the real hardware of your own computers and get one signed report. They must be on a network you own.
  id                                   Print this computer's requester ID, for the other computer's --allow
  provide --allow REQUESTER_ID         Run checks for the named computers (repeat --allow) and print the pairing link
    [--host ADDRESS] [--port PORT]     The address they reach this computer at (default: this computer only, port 18786)
    [--suites FILE]                    What may run here: repositories, refs and their commands (default: suites.json in
                                       the state folder). Not a sandbox: list only code you trust
                                       Ctrl+C finishes the running check first; a second Ctrl+C stops it
  pair LINK                            Save the computer a pairing link names, once it answers
  computers                            Print each paired computer's system, GPUs and suites, as it reports them now
  run --repo NAME --commit HASH --suite NAME
    [--need SYSTEM/BACKEND]            Where it must pass, such as windows/d3d12, macos/metal or linux/vulkan. Repeat it.
                                       Default: every paired computer that has the suite
    [--minutes N]                      Stop each check after this long (default: 60, or less if the suite says so)
  browser [run options]                Approve one fixed run in a local tab. Keep its link private.
  browser --resume RUN_ID              Reopen the same run after closing the requester
  read [RUN_ID] [--wait]               Print stored runs; --wait reconnects, waits for the endings and writes the report
  cancel RUN_ID                        Stop a run's checks and wait for the signed answers
  verify FILE [--expect PLAN_HASH]     Check the signed report against the plan printed before dispatch
    [--logs DIRECTORY]                 Also verify each provider log by its name and SHA-256 digest
Ctrl+C during run leaves the checks running there. State is kept under ~/.reploid/checks.`;
