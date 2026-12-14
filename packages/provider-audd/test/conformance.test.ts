import { describeConformance } from "@stream-scrobbler/provider-testkit/vitest";
import provider from "../src/index.js";

describeConformance(provider, { settings: { apiToken: "not-a-real-token" } });
