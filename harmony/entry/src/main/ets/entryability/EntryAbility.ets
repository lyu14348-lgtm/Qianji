import { UIAbility, Want } from '@kit.AbilityKit';
import { window } from '@kit.ArkUI';
import { ConfigurationConstant, Configuration } from '@kit.AbilityKit';
import { pushService } from '@kit.PushKit';
import { deviceInfo } from '@kit.BasicServicesKit';
import { hilog } from '@kit.PerformanceAnalysisKit';

export default class EntryAbility extends UIAbility {
  // Keep the token out of shared UI storage. The signed-in page obtains it
  // afresh, only when this installation has opted in to system notifications.
  private tokenChanged: (token: string) => void = (token: string): void => {
    if (token) AppStorage.setOrCreate('pushTokenVersion', Date.now());
  };
  private capture(want: Want | undefined): void {
    if (!want?.parameters) return;
    const id = want.parameters['tbNotice'];
    if (typeof id === 'string' && /^(local-)?[a-f0-9]{32}$/.test(id)) {
      AppStorage.setOrCreate('notificationClick', id);
    } else if (want.parameters['tbInbox'] === 'v1') {
      AppStorage.setOrCreate('notificationClick', 'inbox');
    }
  }
  onNewWant(want: Want): void { this.capture(want); }
  onCreate(want: Want): void {
    this.capture(want);
    AppStorage.setOrCreate('systemDark', this.context.config.colorMode === ConfigurationConstant.ColorMode.COLOR_MODE_DARK);
    if (deviceInfo.sdkApiVersion >= 18 && canIUse('SystemCapability.Push.PushService')) {
      try { pushService.on('tokenUpdate', this, this.tokenChanged); } catch { /* Recheck on foreground. */ }
    }
  }
  onDestroy(): void {
    if (deviceInfo.sdkApiVersion >= 18 && canIUse('SystemCapability.Push.PushService')) {
      try { pushService.off('tokenUpdate', this.tokenChanged); } catch { /* No listener installed. */ }
    }
  }
  onConfigurationUpdate(config: Configuration): void {
    AppStorage.setOrCreate('systemDark', config.colorMode === ConfigurationConstant.ColorMode.COLOR_MODE_DARK);
  }
  onWindowStageCreate(stage: window.WindowStage): void {
    try {
      stage.loadContent('pages/Index', (error) => {
        if (error?.code) hilog.error(0, 'ThreeBody', 'Cannot load main page, code %{public}d', error.code);
      });
    } catch (error) {
      hilog.error(0, 'ThreeBody', 'Main page could not be opened');
      throw error as Error;
    }
  }
}
