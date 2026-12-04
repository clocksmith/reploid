// CUJ-05: Multi-peer mesh execution and split failover (covers: MESH-01, MESH-02, MESH-04, MESH-05)
import { register as register1 } from "../fixtures/e2e-slices/chat-capacity-standalone.js";
import { register as register2 } from "../fixtures/e2e-slices/chat-cooperative-real.js";
import { register as register3 } from "../fixtures/e2e-slices/chat-native-split.js";
import { register as register4 } from "../fixtures/e2e-slices/chat-native-whole-model.js";
import { register as register5 } from "../fixtures/e2e-slices/chat-native-whole-model-capacity.js";
import { register as register6 } from "../fixtures/e2e-slices/chat-native-whole-model-tasks.js";
import { register as register7 } from "../fixtures/e2e-slices/chat-open-mesh-real.js";
import { register as register8 } from "../fixtures/e2e-slices/chat-public-mesh.js";
import { register as register9 } from "../fixtures/e2e-slices/chat-search-split.js";
import { register as register10 } from "../fixtures/e2e-slices/chat-search-whole-model.js";
import { register as register11 } from "../fixtures/e2e-slices/public-mesh-failover.js";
import { register as register12 } from "../fixtures/e2e-slices/p2p-actual-inference.js";

register1();
register2();
register3();
register4();
register5();
register6();
register7();
register8();
register9();
register10();
register11();
register12();
