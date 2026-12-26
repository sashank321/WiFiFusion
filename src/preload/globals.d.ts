import type { WiFiFusionApi } from './index'

declare global {
  interface Window {
    wififusion: WiFiFusionApi
  }
}
