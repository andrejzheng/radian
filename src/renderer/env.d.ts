import type { RadianApi } from "../shared/contracts";

declare global {
  interface Window {
    radian: RadianApi;
  }
}
