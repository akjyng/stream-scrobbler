/** Messages between the Firefox background script and the content script. */
import type { CaptureConfig, ClipVerdict } from "../lib/upload.js";

export type ToContent =
  | { readonly target: "content"; readonly type: "start"; readonly channel?: string; /** Started without a click: wait for the player. */ readonly auto: boolean }
  | { readonly target: "content"; readonly type: "stop" };

export type FromContent =
  | { readonly target: "background"; readonly type: "config"; /** Ask the app whether this channel is live, and wait if it isn't. */ readonly channel?: string }
  | {
      readonly target: "background";
      readonly type: "upload";
      readonly pcm: Int16Array | readonly number[];
      readonly sampleRate: number;
      readonly channels: 1 | 2;
      readonly capturedAt: number;
      readonly channel?: string;
    }
  | { readonly target: "background"; readonly type: "status"; readonly text: string }
  | { readonly target: "background"; readonly type: "stopped"; readonly reason: string };

export type ConfigReply = CaptureConfig | ClipVerdict;
export type UploadReply = ClipVerdict;
