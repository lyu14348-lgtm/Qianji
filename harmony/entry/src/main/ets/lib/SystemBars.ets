import { common } from '@kit.AbilityKit';
import { window } from '@kit.ArkUI';
export async function syncSystemBars(context:common.UIAbilityContext,dark:boolean):Promise<void>{
  try {
    const current=await window.getLastWindow(context);
    const background=dark?'#121C2E':'#EFF5FF';
    current.setWindowBackgroundColor(background);
    await current.setWindowSystemBarProperties({statusBarColor:background,navigationBarColor:background,statusBarContentColor:dark?'#F0F4FC':'#17253B',navigationBarContentColor:dark?'#F0F4FC':'#17253B'});
  } catch { /* The app remains usable if a system overlay temporarily owns the window. */ }
}
