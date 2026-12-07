// Browser APIs the widget uses that TypeScript's DOM library lacks or has only in part.

/** Network Information API (Chromium; "type" only on Android). */
interface TtsNetworkInformation extends EventTarget {
  type?: string;
  effectiveType?: string;
  /** Mbit/s */
  downlink?: number;
  saveData?: boolean;
}

interface Navigator {
  /** WebGPU: only whether an adapter exists is asked */
  readonly gpu?: { requestAdapter(): Promise<unknown | null> };
  readonly connection?: TtsNetworkInformation;
}
