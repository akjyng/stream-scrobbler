import fakeProvider from "@stream-scrobbler/provider-fake";
import { describeConformance } from "@stream-scrobbler/provider-testkit/vitest";

describeConformance(fakeProvider);
