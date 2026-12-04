// CUJ-03: Conversation recovery, settings, and thread history (covers: KEEP-01, KEEP-02, KEEP-03, KEEP-04, KEEP-05)
import { register as register1 } from "../fixtures/e2e-slices/context-recovery.js";
import { register as register2 } from "../fixtures/e2e-slices/search-recovery.js";
import { register as register3 } from "../fixtures/e2e-slices/poolday-react-settings.js";
import { register as register4 } from "../fixtures/e2e-slices/conversation-repair.js";
import { register as register5 } from "../fixtures/e2e-slices/history-tabs.js";

register1();
register2();
register3();
register4();
register5();
