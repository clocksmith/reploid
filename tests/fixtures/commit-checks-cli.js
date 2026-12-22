/**
 * `reploid checks` as shipped (server/checks/checks-command.js), saying it is the computer in REPLOID_TEST_COMPUTER (JSON
 * { os, arch, gpus }) instead of asking this one's GPU. Everything else is real: git, processes, signatures and HTTP.
 */
import { runChecksCommand } from '../../server/checks/checks-command.js';

process.exitCode = await runChecksCommand(process.argv.slice(2), { self: { describe: async () => JSON.parse(process.env.REPLOID_TEST_COMPUTER) } });
