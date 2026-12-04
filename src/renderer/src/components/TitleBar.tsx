import { APP_NAME } from '@shared/branding'
import appIcon from '../../../../resources/icon-dark.png'
import { TITLE_BAR_HEIGHT } from '../theme'

const isMac = window.wifianalyzer.platform === 'darwin'

/** The app's brand on a strip the window is
 * dragged by. The OS's own controls sit over it (see main/index.ts): macOS's traffic lights at
 * the left, Windows' and Linux's minimize/maximize/close at the right. */
export function TitleBar(): React.JSX.Element {
  return (
    <div
      style={{ height: TITLE_BAR_HEIGHT }}
      className={`flex shrink-0 items-center border-b-[0.5px] border-border bg-card [-webkit-app-region:drag] ${
        isMac ? 'justify-center px-[94px]' : 'pl-6 pr-[140px]'
      }`}
    >
      <div className="flex min-w-0 items-center gap-2.5 font-sans text-sm font-bold tracking-tight">
        <img className="size-6 shrink-0" src={appIcon} alt="" />
        <span className="truncate">{APP_NAME}</span>
      </div>
    </div>
  )
}
