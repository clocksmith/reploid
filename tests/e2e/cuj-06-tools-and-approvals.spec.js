// CUJ-06: Tool calling, change passports, and approvals (covers: JOB-01, JOB-02, JOB-03, JOB-04, JOB-05)
import { register as register1 } from "../fixtures/e2e-slices/chat-tools-no-popup.js";
import { register as register2 } from "../fixtures/e2e-slices/tool-calling-smoke.js";
import { register as register3 } from "../fixtures/e2e-slices/agent-goals.js";
import { register as register4 } from "../fixtures/e2e-slices/change-passport.js";

register1();
register2();
register3();
register4();
