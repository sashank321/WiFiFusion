import type { WiFiAnalyzerApi } from './index'

declare global {
  interface Window {
    wifianalyzer: WiFiAnalyzerApi
  }
}
