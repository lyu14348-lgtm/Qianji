import { common, wantAgent } from '@kit.AbilityKit';
import { notificationManager } from '@kit.NotificationKit';
import { pushService } from '@kit.PushKit';
import { deviceInfo } from '@kit.BasicServicesKit';
import { util } from '@kit.ArkTS';
import { NativeApi } from './Api';
import { LocalStore } from './LocalStore';
import { ApprovalLink, Channel, LiveRequest, PlatformState } from './Models';

export interface NoticeRoute { kind:string; id:string; }
interface LocalRoute { handle:string; expires:number; route:NoticeRoute; }
interface OpenNotice { installationId:string; noticeId:string; }

interface PushConfig { ok: boolean; configured: boolean; }
interface PushBinding { installationId: string; enabled: boolean; token?: string; }
interface ChannelMarker { unread: number; created: string; }
interface UnreadMarker {
  messages: Record<string, ChannelMarker>;
  activities: number;
  approvals: number;
  requests: string[];
  approvalKeys: string[];
}

const PUSH_PATH: string = '/push/harmony';
const LOCAL_NOTICE: number = 4712;
const TEST_NOTICE: number = 4713;

function marker(state: PlatformState): UnreadMarker {
  const messages: Record<string, ChannelMarker> = {};
  state.channels.forEach((channel: Channel) => {
    if (channel.last && channel.last.sender_id !== state.me.id && (channel.unread || 0) > 0) {
      messages[channel.id] = { unread: channel.unread || 0, created: channel.last.created };
    }
  });
  return {
    messages: messages, activities: state.me.activityUnread || 0, approvals: state.me.computerPending || 0,
    requests: (state.interactions || []).map((item: LiveRequest) => item.id),
    approvalKeys: (state.approvalLinks || []).map((item: ApprovalLink) => item.key)
  };
}

function hasChanges(previous: UnreadMarker, next: UnreadMarker): boolean {
  return next.activities > previous.activities || next.approvals > previous.approvals ||
    next.approvalKeys.some((id: string) => !previous.approvalKeys.includes(id)) ||
    next.requests.some((id: string) => !previous.requests.includes(id)) ||
    Object.keys(next.messages).some((id: string) => {
      const old = previous.messages[id];
      return !old || next.messages[id].unread > old.unread || old.created !== next.messages[id].created;
    });
}

function localTarget(old:UnreadMarker,next:UnreadMarker):NoticeRoute {
  const request=next.requests.find((id:string)=>!old.requests.includes(id));
  if(request)return {kind:'request',id:request};
  const approval=next.approvalKeys.find((id:string)=>!old.approvalKeys.includes(id));
  if(approval)return {kind:'approval',id:approval};
  const channel=Object.keys(next.messages).find((id:string)=>!old.messages[id]||
    next.messages[id].unread>old.messages[id].unread||next.messages[id].created!==old.messages[id].created);
  if(channel)return {kind:'message',id:channel};
  return {kind:'inbox',id:''};
}

// No notification carries message text, account names, verification data or a
// server-provided deep link. Tapping can only open our own entry ability.
async function localNotice(test: boolean, english: boolean, stillValid: () => boolean, handle:string=''): Promise<boolean> {
  const id = test ? TEST_NOTICE : LOCAL_NOTICE;
  const parameters:Record<string,Object>={};
  if(handle){parameters['tbNotice']=handle;parameters['tbInbox']='v1';}
  const action: wantAgent.WantAgentInfo = {
    wants: [{ bundleName: 'org.example.qianji', abilityName: 'EntryAbility',
      parameters: parameters }],
    operationType: wantAgent.OperationType.START_ABILITY,
    requestCode: id, wantAgentFlags: [wantAgent.WantAgentFlags.UPDATE_PRESENT_FLAG]
  };
  try {
    const request: notificationManager.NotificationRequest = {
      id: id, notificationSlotType: notificationManager.SlotType.SOCIAL_COMMUNICATION,
      tapDismissed: true, wantAgent: await wantAgent.getWantAgent(action),
      content: {
        notificationContentType: notificationManager.ContentType.NOTIFICATION_CONTENT_BASIC_TEXT,
        normal: {
          title: english ? 'Qianji' : '千机',
          text: test ? (english ? 'This phone can display notifications.' : '这台手机可以显示系统通知。') :
            (english ? 'Open the app to check new activity.' : '有新消息或待处理事项，打开千机查看。')
        }
      }
    };
    if (!stillValid()) return false;
    await notificationManager.publish(request);
    return true;
  } catch { return false; }
}

export async function openPhoneSettings(context: common.UIAbilityContext): Promise<boolean> {
  if (deviceInfo.sdkApiVersion < 13) return false;
  try { await notificationManager.openNotificationSettings(context); return true; } catch { return false; }
}

// One instance per signed-in page. Tokens are neither persisted nor logged.
// The saved choice applies to this installation, service and member only.
export class PhoneNotifications {
  private api: NativeApi;
  private store: LocalStore;
  private changed: (state: string) => void;
  private scope: string = '';
  private installationId: string = '';
  private generation: number = 0;
  private status: string = 'off';
  private optedIn: boolean = false;
  private checkedAt: number = 0;
  private pollingAt: number = 0;
  private foreground: boolean = true;
  private visibilityVersion: number = 0;
  private previous: UnreadMarker | undefined = undefined;
  private backgroundBusy: boolean = false;
  private queue: Promise<void> = Promise.resolve();

  constructor(api: NativeApi, store: LocalStore, changed: (state: string) => void) {
    this.api = api;
    this.store = store;
    this.changed = changed;
  }

  private current(version: number): boolean {
    return version === this.generation && this.installationId.length > 0 && !!this.api.userId &&
      this.scope === this.api.origin + '|' + this.api.userId;
  }

  private key(): string { return 'phone.notify.' + this.installationId + '|' + this.scope; }

  private update(version: number, state: string): void {
    if (!this.current(version)) return;
    this.status = state;
    this.changed(state);
  }

  detach(): void {
    this.generation++;
    this.scope = '';
    this.installationId = '';
    this.checkedAt = 0;
    this.pollingAt = 0;
    this.previous = undefined;
    this.optedIn = false;
    this.status = 'off';
    this.changed('off');
  }

  // Called only after /client-devices succeeds for this authenticated member.
  observe(state: PlatformState, installationId: string): void {
    if (!installationId || !this.api.userId || state.me.id !== this.api.userId) return;
    const scope = this.api.origin + '|' + this.api.userId;
    const first = this.scope !== scope || this.installationId !== installationId;
    if (first) {
      this.detach();
      this.scope = scope;
      this.installationId = installationId;
    }
    // A pending foreground refresh may finish after the page was hidden.
    // Only a background check can advance its own unread baseline then.
    if (first || this.foreground) this.previous = marker(state);
    const interval = this.status === 'ready' ? 15 * 60000 : 60000;
    if (first || (this.status !== 'off' && Date.now() - this.checkedAt >= interval)) {
      this.sync();
    }
  }

  visibility(active: boolean): void {
    if (active !== this.foreground) this.visibilityVersion++;
    this.foreground = active;
    if (active && this.status !== 'off') this.sync();
  }

  sync(): Promise<void> { return this.enqueue('sync'); }

  toggle(context: common.UIAbilityContext, enabled: boolean): Promise<void> {
    return this.enqueue(enabled ? 'enable' : 'disable', context);
  }

  private enqueue(action: string, context?: common.UIAbilityContext): Promise<void> {
    const version = this.generation;
    this.checkedAt = Date.now();
    this.queue = this.queue.then(async () => {
      if (!this.current(version)) return;
      await this.apply(version, action, context);
    }).catch(() => { this.update(version, this.optedIn ? 'retry' : 'off'); });
    return this.queue;
  }

  private async unregister(version: number): Promise<boolean> {
    if (!this.current(version) || !this.api.origin.startsWith('https://')) return true;
    const body: PushBinding = { installationId: this.installationId, enabled: false };
    try {
      const result = await this.api.json<PushConfig>(PUSH_PATH, 'POST', body);
      return result.ok === true;
    } catch { return false; }
  }

  private async apply(version: number, action: string, context?: common.UIAbilityContext): Promise<void> {
    const key = this.key();
    const choice = await this.store.get(key, 'off');
    if (!this.current(version)) return;
    if (action === 'disable' || (choice === 'removing' && action === 'sync')) {
      this.optedIn = false;
      this.update(version, 'removing');
      await this.store.put(key, 'removing');
      await this.store.put(key+'.open','');
      if (!this.current(version)) return;
      await notificationManager.cancel(LOCAL_NOTICE).catch(() => {});
      await notificationManager.cancel(TEST_NOTICE).catch(() => {});
      if (await this.unregister(version) && this.current(version)) {
        await this.store.put(key, 'off');
        this.update(version, 'off');
      }
      return;
    }
    if (choice !== 'on' && action !== 'enable') { this.optedIn = false; this.update(version, 'off'); return; }
    if (action === 'enable') {
      await this.store.put(key, 'on');
      if (!this.current(version)) return;
    }
    this.optedIn = true;
    let allowed = false;
    try {
      allowed = await notificationManager.isNotificationEnabled();
      if (!this.current(version)) return;
      if (action === 'enable' && !allowed && context) {
        try { await notificationManager.requestEnableNotification(context); } catch { /* Recheck actual OS permission. */ }
        if (!this.current(version)) return;
        allowed = await notificationManager.isNotificationEnabled();
      }
    } catch { this.update(version, 'denied'); return; }
    if (!this.current(version)) return;
    if (!allowed) {
      this.update(version, 'denied');
      if (choice === 'on') await this.unregister(version);
      return;
    }
    if (!this.api.origin.startsWith('https://')) { this.update(version, 'local'); return; }
    const config = await this.api.json<PushConfig>(PUSH_PATH);
    if (!this.current(version)) return;
    if (!config.ok || !config.configured) { this.update(version, 'local'); return; }
    let token: string = '';
    try { token = await pushService.getToken(); } catch { this.update(version, 'service'); return; }
    if (!this.current(version)) return;
    if (!token || token.trim() !== token) { this.update(version, 'service'); return; }
    const body: PushBinding = { installationId: this.installationId, enabled: true, token: token };
    const response = await this.api.json<PushConfig>(PUSH_PATH, 'POST', body);
    this.update(version, response.ok && response.configured ? 'ready' : 'local');
  }

  async test(english: boolean): Promise<boolean> {
    const version = this.generation;
    try {
      if (!this.current(version) || !this.enabled() || !await notificationManager.isNotificationEnabled() ||
        !this.current(version)) return false;
      const posted = await localNotice(true, english, () => this.current(version) && this.enabled());
      return posted && this.current(version);
    } catch { return false; }
  }

  // Resolve only after login and a fresh state read. A click carries no
  // channel ID, user name, form value or path to be executed by the app.
  async resolveNotice(handle:string):Promise<NoticeRoute> {
    const version=this.generation;
    const fallback:NoticeRoute={kind:'inbox',id:''};
    const key=this.key();
    if(!this.current(version)||!(/^(local-)?[a-f0-9]{32}$/.test(handle))||
      await this.store.get(key,'off')!=='on'||!this.current(version))return fallback;
    if(handle.startsWith('local-')){
      const raw=await this.store.get(key+'.open','');
      if(!raw||!this.current(version))return fallback;
      const saved=JSON.parse(raw) as LocalRoute;
      if(saved.handle!==handle||saved.expires<=Date.now())return fallback;
      await this.store.put(key+'.open','');
      return this.current(version)?saved.route:fallback;
    }
    if(!this.api.origin.startsWith('https://'))return fallback;
    const body:OpenNotice={installationId:this.installationId,noticeId:handle};
    const route=await this.api.json<NoticeRoute>(PUSH_PATH+'/open','POST',body);
    return this.current(version)?route:fallback;
  }

  private enabled(): boolean {
    return this.optedIn && ['ready', 'local', 'service', 'retry'].includes(this.status);
  }

  private canNotifyLocally(version: number, visibility: number): boolean {
    return !this.foreground && this.visibilityVersion === visibility && this.current(version) &&
      this.status !== 'ready' && this.enabled();
  }

  // Best effort only while the OS still schedules the existing page timer.
  // No persistent task or keep-alive. A registered remote push owns delivery.
  async background(english: boolean): Promise<void> {
    const version = this.generation;
    const visibility = this.visibilityVersion;
    const valid = (): boolean => this.canNotifyLocally(version, visibility);
    if (!this.previous || !valid() || this.backgroundBusy || Date.now() - this.pollingAt < 30000) return;
    this.backgroundBusy = true;
    this.pollingAt = Date.now();
    try {
      if (!await notificationManager.isNotificationEnabled() || !valid()) return;
      const state = await this.api.json<PlatformState>('/state');
      if (!valid() || state.me.id !== this.api.userId || !this.previous) return;
      const next = marker(state);
      if (hasChanges(this.previous, next)) {
        const saved:LocalRoute={handle:'local-'+util.generateRandomUUID(true).replace(/-/g,''),
          expires:Date.now()+900000,route:localTarget(this.previous,next)};
        await this.store.put(this.key()+'.open',JSON.stringify(saved));
        if(!valid()||!await localNotice(false,english,valid,saved.handle))return;
      }
      if (!valid()) return;
      this.previous = next;
    } catch { /* Polling must not disturb the visible session. */ }
    finally { this.backgroundBusy = false; }
  }
}
