import { themePalette } from '../lib/ThemePalette';
import { ComputerTarget, TargetList, LiveRequest, LiveReply, TargetKey } from '../lib/Models';
import { inlineReceipt, replyRows, replySummary } from '../lib/ReplyReceipts';
import {NativeNotificationHistory} from '../components/NotificationHistory';
import { NoticeRoute, PhoneNotifications, openPhoneSettings } from '../lib/PhoneNotifications';
import {ReplyRequest} from '../lib/Models';
import {ReadMessagesBody, MessageRead, Delivery} from '../lib/Models';
import { syncSystemBars } from '../lib/SystemBars';
import { common } from '@kit.AbilityKit';
import { KeyboardAvoidMode } from '@kit.ArkUI';
import { util } from '@kit.ArkTS';
import { deviceInfo } from '@kit.BasicServicesKit';
import { NativeApi, ApiFailure } from '../lib/Api';
import { LocalStore } from '../lib/LocalStore';
import { normalizeOrigin, rebaseMentions, sendPayload } from '../lib/Protocol';
import { ChatImage } from '../components/ChatImage';
import { isChatImage } from '../lib/ChatImagePolicy';
import { uploadFile, saveAttachment, changeAvatar } from '../lib/Files';
import { NativeFriends, NativeCommandPermissions } from '../components/SocialPanels';
import { NativeComputerAccess } from '../components/ComputerAccess';
import { ChatApprovals, automaticInChat, activeApprovalLabel, matchesChatApproval } from '../components/ChatApprovals';
import { ChatApprovalChange } from '../lib/Models';
import { AgentHandoff, HandoffChange, WorkSession, WorkSessions, WorkScope } from '../lib/Models';
import { NativeWorkSessions } from '../components/WorkSessions';
import { DeskPreviewControl, NativeDeskPreview } from '../components/DeskPreview';
import { approvalExplanation, groupPreviewTarget, hasCurrentUsage, matchHandoff, messageApprovals, validPrivateInput, workPath, validWorkState } from '../lib/SessionPolicy';
import { ApprovalLink } from '../lib/Models';
import { AgentAvatar } from '../components/AgentAvatar';
import { NativeTaskAdoption } from '../components/TaskAdoption';
import { NativeVerificationPanel, verificationStateLabel } from '../components/VerificationPanel';
import {NativeBackupPanel} from '../components/BackupPanel';
import { NativeVerificationEvidence, VerificationCheckResult, VerificationCheck, NativeTaskAction } from '../lib/Models';
import { ChannelMembersBody, FriendRequest } from '../lib/Models';
import { PlatformState, Channel, Message, Person, Mention, Attachment, PendingMessage, SendMessage, NativeSettings, Bootstrap, LoginBody, SignupBody, RegistrationBody, RegistrationProof, RegistrationVerify, EmailBody, ResetBody, Ok, ProfileBody, ChannelBody, ChannelCreated, DeviceBody, ClientDevice, RunnerDevice, NativeTask, AgentProfile, ModelSelection, Memory, MemoryList, MemoryBody, PasswordBody, Appearance, AgentBody, Notice, Snapshot, Quota, ConfirmBody, NativeHelp, NativeAgreement, HelpDecision } from '../lib/Models';
interface ViewedImage { scope: string; channelId: string; messageId: string; file: Attachment; }
interface SeenBody {messageId:string;}
interface ExecutionPreference {mode:'auto'|'chat'|'project';target?:TargetKey;}
const CLIENT_VERSION:string='0.22.3';

@Entry
@Component
struct Index {
  private visibleReadIds:string[]=[];
  private reading:boolean=false;
  private readTimer:number=-1;
  private messageHeights:Record<string,number>={};
  private messageRatios:Record<string,number>={};
  private seenKey:string='';
  private seeing:boolean=false;
  @State private data: PlatformState = { me: { id: '', name: '', role: '' }, members: [], channels: [], notifications: [], appearance: { mode: 'system', accent: 'ocean', reduceTransparency: false, reduceMotion: false, version: 0 } };
  @StorageLink('systemDark') private systemDark: boolean = false;
  @State private ready: boolean = false;
  @State private initialized: boolean = false;
  @State private busy: boolean = false;
  @State private error: string = '';
  @State private online: boolean = false;
  @State private language: string = 'zh-CN';
  @State private page: string = 'messages';
  @State private detail: string = '';
  @State private detailTrail: string[] = [];
  @State private accessFolder: string = '';
  @State private accessAgent: string = '';
  @State private reviewKey: string = '';
  @State private workAgent:string='';
  @State private profileTab:string='sessions';
  @State private workEditor:string='';
  @State private desk:string='';
  private deskControl:DeskPreviewControl=new DeskPreviewControl();
  @State private noticeDetail:boolean=false;
  private stateRequest:number=0;
  private stateApplied:number=0;
  private detailScroll: Scroller = new Scroller();
  @State private viewedImage: ViewedImage | undefined = undefined;
  @State @Watch('resetViewedImage') private channelId: string = '';
  @State private expandedReply: string = '';
  @State private messages: Message[] = [];
  @State private search: string = '';
  @State private text: string = '';
  @State private mentions: Mention[] = [];
  @State private attachments: Attachment[] = [];
  @State private pending: PendingMessage | undefined = undefined;
  @State private emoji: boolean = false;
  @State private mentionOpen: boolean = false;
  @State private caret: number = 0;
  @State private mentionStart: number = -1;
  @State private viewportWidth: number = 390;
  @State private origin: string = '';
  @State private allowLan: boolean = false;
  @State private authMode: string = 'login';
  @State private emailRequired: boolean = true;
  @State private executionTargets:ComputerTarget[]=[];
  @State private pickedTarget:ComputerTarget|undefined=undefined;
  @State private textOnly:boolean=false;
  @State private targetMenu:boolean=false;
  @State private targetReady:boolean=false;
  @State private targetLoading:boolean=false;
  @State private targetInvalid:boolean=false;
  @State private defaultTarget:TargetKey|undefined=undefined;
  @State private automatic:boolean=true;
  @State private choosingDefault:boolean=false;
  @State private targetHint:string='';
  @State private approvalFresh:boolean=false;
  private nextApprovalCheck:number=0;
  @State private liveList:boolean=false;
  @State private requestView:LiveRequest|undefined=undefined;
  @State private replyText:string='';
  private targetEpoch:number=0;
  @State private authStep:number=0;
  @State private resendSeconds:number=0;
  @State private passwordVisible:boolean=false;
  private authTimer:number=-1;
  @State private registrationToken:string='';
  @State private email: string = '';
  @State private name: string = '';
  @State private password: string = '';
  @State private confirmPassword: string = '';
  @State private code: string = '';
  @State private token: string = '';
  @State private groupName: string = '';
  @State private direct: boolean = false;
  @State private selected: string[] = [];
  @State private devices: ClientDevice[] = [];
  @State private runners: RunnerDevice[] = [];
  @State private tasks: NativeTask[] = [];
  @State private expandedTask:string='';
  @State private helpItems: NativeHelp[] = [];
  @State private helpAgents: string[] = [];
  @State private helpCanManage: boolean = false;
  @State private helpReason: string = "";
  @State private helpTarget: string = "";
  @State private profiles: AgentProfile[] = [];
  @State private memories: Memory[] = [];
  @State private memoryId: string = '';
  @State private memoryTitle: string = '';
  @State private memoryContent: string = '';
  @State private memoryVersion: number = 0;
  @State private memoryChannelId: string | null = null;
  @State private avatars: Record<string, string> = {};
  @State private agentName: string = 'Codex';
  @State private agentRole: string = '';
  @State private agentCommand: string = 'codex';
  @State private agentAdvanced:boolean=false;
  @State private adapter: string = 'codex_appserver';
  @State private agentProvider:string='codex';
  private cliIds:string[]=['codex','antigravity','qoder','claude','qwen','kimi','cursor','deepseek','custom'];
  private cliNames:string[]=['Codex','Antigravity','Qoder','Claude Code','Qwen Code','Kimi CLI','Cursor CLI','DeepSeek Harness','Other CLI'];
  private cliCommands:string[]=['codex','agy','qodercli','claude','qwen','kimi','cursor-agent','dsh',''];
  private cliAdapters:string[]=['codex_appserver','acp','qoder_sdk','claude_print','acp','acp','cursor_print','acp','manual'];
  @State private destructiveConfirm: string = '';
  private store: LocalStore = new LocalStore();
  private api: NativeApi = new NativeApi(this.store);
  @StorageLink('pushTokenVersion') @Watch('refreshNotifications') private pushTokenVersion: number = 0;
  @StorageLink('notificationClick') @Watch('noticeArrived') private notificationClick:string='';
  @State private notificationStatus: string = 'off';
  @State private notificationBusy: boolean = false;
  @State private notificationFeedback: string = '';
  private notificationScope: string = '';
  private phoneNotifications: PhoneNotifications = new PhoneNotifications(this.api, this.store, (status: string) => {
    this.notificationStatus = status;
  });
  @State private settings: NativeSettings | undefined = undefined;
  private timer: number = -1;
  private refreshing: boolean = false;
  private active: boolean = true;
  private lastDevice: number = 0;
  private lastAvatar: string = '';
  private avatarRetryAfter:number=0;
  private scroller: Scroller = new Scroller();
  private scrollLatest:boolean=false;
  private chatAtBottom:boolean=true;
  private input: TextAreaController | undefined = this.inputController();
  private inputController(): TextAreaController | undefined {
    if (canIUse('SystemCapability.ArkUI.ArkUI.Full')) {
      return new TextAreaController();
    }
    return undefined;
  }
  private emojis: string[] = ['😀','😊','😂','🥰','😎','🤔','😮','😢','😭','😅','🥳','🤩','👍','👎','👏','🙌','🤝','🙏','💪','👀','❤️','💙','💜','💚','🔥','✨','🎉','🚀','💡','✅','⚠️','❓','📌','📎','🎨','🎯','🌍','☕','🍀','🪐','🧠','💬','📚','🛠️','🎬','🎵','📷','🌟'];

  private cliStatus(status:string):string {
    switch(status){
      case 'connected':return this.label('已连接','Connected');
      case 'authenticated_subscription':return this.label('会员已登录','Subscription signed in');
      case 'authenticated_other':return this.label('已登录，未确认会员状态','Signed in, plan unconfirmed');
      case 'not_installed':return this.label('这台电脑还未安装智能体','Agent not installed on this computer');
      case 'login_required':return this.label('请在电脑上登录智能体','Sign in to the agent on your computer');
      case 'configuration_required':return this.label('请在电脑上完成设置','Finish setup on the computer');
      case 'adapter_pending':return this.label('正在准备连接','Preparing connection');
      case 'connection_failed':return this.label('连接失败，请在电脑上检查','Check the connection on your computer');
      case 'timeout':return this.label('连接超时','Connection timed out');
      default:return this.label('连接状态待确认','Connection unconfirmed');
    }
  }
  private taskStatus(state:string):string {
    switch(state){
      case 'queued':return this.label('已排队','Queued');
      case 'pending':case 'waiting':return this.label('等待开始','Waiting to start');
      case 'leased':case 'assigned':return this.label('已分配','Assigned');
      case 'running':return this.label('正在执行','In progress');
      case 'review':return this.label('等待确认结果','Awaiting review');
      case 'verifying':return this.label('正在检查结果','Checking results');
      case 'paused':return this.label('已暂停','Paused');
      case 'blocked':return this.label('等待处理','Needs attention');
      case 'cancelled':case 'canceled':return this.label('已取消','Cancelled');
      case 'failed':return this.label('执行失败','Failed');
      case 'done':case 'completed':case 'accepted':return this.label('已完成','Completed');
      default:return this.label('状态待确认','Status unconfirmed');
    }
  }
  private accentTitle(key:string):string {
    if(key==='violet')return this.label('鸢紫','Violet');
    if(key==='jade')return this.label('松绿','Jade');
    if(key==='rose')return this.label('玫瑰','Rose');
    if(key==='amber')return this.label('琥珀','Amber');
    if(key==='lagoon')return this.label('湖青','Lagoon');
    if(key==='iris')return this.label('靛蓝','Indigo');
    if(key==='slate')return this.label('岩灰','Slate');
    return this.label('海蓝','Ocean');
  }
  private themeColor(key:string):string {
    if(key==='violet')return '#7950be';
    if(key==='jade')return '#137862';
    if(key==='rose')return '#b13f6d';
    if(key==='amber')return '#ad501b';
    if(key==='lagoon')return '#007582';
    if(key==='iris')return '#5257ba';
    if(key==='slate')return '#50647b';
    return '#1864d6';
  }
  private label(zh: string, en: string): string { return this.language === 'en' ? en : zh; }
  private context(): common.UIAbilityContext { return this.getUIContext().getHostContext() as common.UIAbilityContext; }
  private scope(): string { return this.api.origin + '|' + this.data.me.id; }
  private themeName(key:string):string {
    if(key==='apricot')return this.label('奶油杏','Apricot');
    if(key==='grove')return this.label('松林','Grove');
    if(key==='wisteria')return this.label('紫藤','Wisteria');
    if(key==='bay')return this.label('海湾','Bay');
    if(key==='peony')return this.label('蔷薇','Peony');
    return this.label('经典','Classic');
  }
  private themeAccent(key:string):string {
    if(key==='apricot')return 'amber';
    if(key==='grove')return 'jade';
    if(key==='wisteria')return 'violet';
    if(key==='bay')return 'lagoon';
    if(key==='peony')return 'rose';
    return 'ocean';
  }
  private palette(index:number):string {return themePalette(this.data.appearance.theme||'classic',this.dark())[index];}
  private accent(): string { return this.themeColor(this.data.appearance.accent); }
  private dark(): boolean { return this.data.appearance.mode === 'dark' || (this.data.appearance.mode === 'system' && this.systemDark); }
  private foreground(): string { return this.dark() ? '#F0F4FC' : this.palette(5); }
  private pageBackground(): string { return this.palette(0); }
  private surface(): string { return this.palette(3); }
  private person(id: string): Person { return this.data.members.find((member: Person) => member.id === id) || { id, name: this.label('成员','Member'), role: '' }; }
  private channel(): Channel | undefined { return this.data.channels.find((item: Channel) => item.id === this.channelId); }
  private channelName(channel: Channel): string { return channel.kind === 'direct' ? this.person(channel.members.find((id: string) => id !== this.data.me.id) || '').name : channel.name; }
  private channelPerson(channel: Channel): Person { return channel.kind === 'direct' ? this.person(channel.members.find((id: string) => id !== this.data.me.id) || '') : { id: channel.id, name: channel.name, role: '', kind: 'group' }; }
  private report(error: Error): void {
    this.error = error.message;
    if ((error as ApiFailure).status === 401) this.resetNotifications();
    if ((error as ApiFailure).status === 401) { this.ready = false; this.detail = ''; this.channelId = ''; this.messages = []; this.avatars = {}; this.lastAvatar='';this.memories = []; }
  }
  private async act(job: () => Promise<void>): Promise<void> {
    if (this.busy) return;
    this.busy = true; this.error = '';
    try { await job(); } catch (error) { this.report(error as Error); } finally { this.busy = false; }
  }
  aboutToAppear(): void {
    this.active = true;
    this.authTimer=setInterval(()=>{if(this.resendSeconds>0)this.resendSeconds--;},1000);
    this.getUIContext().setKeyboardAvoidMode(KeyboardAvoidMode.RESIZE);
    this.act(async () => {
      await this.store.open(this.context()); this.settings = await this.store.settings();
      this.origin = this.settings.origin || ''; this.allowLan = this.settings.allowLan; this.language = await this.store.get('language', 'zh-CN');
      if (this.origin) {
        await this.api.configure(this.origin, this.allowLan);
        const bootstrap = await this.api.json<Bootstrap>('/bootstrap'); this.emailRequired = bootstrap.emailRequired; this.authMode = 'login';
        if (!bootstrap.needsSetup) { try { await this.loadState(); } catch (error) { if ((error as ApiFailure).status !== 401) throw error as Error; } }
      }
    }).finally(() => { this.initialized = true;syncSystemBars(this.context(),this.dark());this.noticeArrived(); });
    this.timer = setInterval(() => {
      if (this.ready && this.active) this.refresh();
      else if (this.ready) this.phoneNotifications.background(this.language === 'en');
    }, 5000);
  }
  aboutToDisappear(): void { this.resetNotifications(); this.viewedImage = undefined; this.active = false; clearInterval(this.timer);clearInterval(this.authTimer);clearTimeout(this.readTimer); }
  onPageHide(): void { this.active = false;this.closeDesk();this.phoneNotifications.visibility(false);this.clearRequest(); }
  onPageShow(): void { this.active = true;this.phoneNotifications.visibility(true); if (this.ready) {this.refresh();if(!this.notificationClick)this.flushReads();} }
  private refreshNotifications(): void { if (this.ready) this.phoneNotifications.sync(); }
  private noticeArrived():void {
    if(this.notificationClick&&this.active&&this.initialized&&this.ready)this.refresh();
  }
  private async followNotice():Promise<void>{
    const handle=this.notificationClick;
    const scope=this.scope();
    const current=():boolean=>this.active&&this.ready&&this.notificationClick===handle&&
      this.scope()===scope&&this.api.userId===this.data.me.id;
    if(!handle||!current())return;
    // Never dismiss unsaved edits or an active verification to follow a tap.
    if(this.workEditor||this.requestView||this.desk||this.viewedImage||
      (this.detail&&!['computer-approvals','chat-approvals','phone-notifications','work-sessions'].includes(this.detail))){
      this.notificationClick='';
      this.error=this.label('已保留当前页面。请返回后查看最新消息和待办。','Kept your current page. Go back to check messages and requests.');
      return;
    }
    let route:NoticeRoute={kind:'inbox',id:''};
    try{route=await this.phoneNotifications.resolveNotice(handle);}
    catch(e){
      if(![403,404,409,410].includes((e as ApiFailure).status))throw e as Error;
    }
    if(!current())return;
    this.notificationClick='';
    this.noticeDetail=false;
    if(route.kind==='request'){
      const req=this.data.interactions?.find((item:LiveRequest)=>item.id===route.id);
      if(req){
        this.liveList=true;
        await this.showRequest(req);
        return;
      }
    }
    this.liveList=false;
    if(route.kind==='approval'&&this.data.approvalLinks?.some((item:ApprovalLink)=>item.key===route.id)){
      this.detail='';this.detailTrail=[];
      this.goDetail('computer-approvals');this.reviewKey=route.id;
      return;
    }
    if(this.text||this.attachments.length||this.pending){
      this.error=this.label('已保留当前草稿。请到消息或通知查看更新。','Draft kept. Check Messages or Notifications for updates.');
      return;
    }
    this.detail='';this.detailTrail=[];this.targetMenu=false;
    const chat=this.data.channels.find((item:Channel)=>item.id===route.id&&!item.dissolved);
    if(route.kind==='message'&&chat){
      this.page='messages';await this.openChat(chat);return;
    }
    this.channelId='';this.messages=[];this.page='notifications';
    if(handle!=='inbox')this.error=this.label('这条提醒已处理或失效，请查看最新消息和待办。','This alert has closed or expired. Check the latest messages and requests.');
  }
  private resetNotifications(): void {
    this.closeDesk();
    this.notificationClick='';
    this.phoneNotifications.detach();
    this.notificationScope = '';
    this.notificationFeedback = '';
    this.lastDevice = 0;
  }
  onBackPress():boolean{
    if(this.desk){if(!this.deskControl.back())this.closeDesk();return true;}
    if(this.viewedImage){this.closeImage();return true;}
    if(this.requestView){this.clearRequest();return true;}
    if(this.liveList){this.liveList=false;return true;}
    if(this.targetMenu){this.targetMenu=false;this.scrollLatest=this.chatAtBottom;return true;}
    if(this.detail){this.backDetail();return true;}
    if(this.page==='notifications'&&this.noticeDetail){this.noticeDetail=false;return true;}
    if(this.channelId){this.channelId='';return true;}
    return false;
  }
  private async connect(): Promise<void> {
    if(!this.origin.trim())throw new Error(this.label('请输入服务器地址','Enter a server address'));
    const origin = normalizeOrigin(this.origin, this.allowLan);
    if (origin !== this.settings?.origin) this.resetNotifications();
    if (origin !== this.settings?.origin) { await this.api.clear(); this.ready = false; this.channelId = ''; this.messages = []; this.avatars = {}; this.memories = []; this.pending = undefined; }
    await this.api.configure(origin, this.allowLan);
    const bootstrap = await this.api.json<Bootstrap>('/bootstrap'); this.emailRequired = bootstrap.emailRequired; this.authMode = this.authMode==='register'?'register':'login';this.authStep=0;
    const settings: NativeSettings = { origin, allowLan: this.allowLan, installationId: this.settings?.installationId || util.generateRandomUUID(true) };
    await this.store.put('connection', JSON.stringify(settings)); this.settings = settings; this.origin = origin; this.detail = '';this.detailTrail=[];
  }
  private alertIncoming(state:PlatformState):void{
    if(!this.ready||this.data.me.id!==state.me.id)return;
    const incoming=state.social?.incoming||[];
    const newRequest=incoming.find((r:FriendRequest)=>!this.data.social?.incoming.some((old:FriendRequest)=>old.id===r.id));
    const directs=state.channels.filter((c:Channel)=>{
      if(c.kind!=='direct'||!c.unread||!c.last||c.last.sender_id===state.me.id)return false;
      if(this.page==='messages'&&!this.detail&&c.id===this.channelId)return false;
      const old=this.data.channels.find((prev:Channel)=>prev.id===c.id);
      return !old||(old.unread||0)<c.unread||old.last?.created!==c.last.created;
    });
    const alerts:string[]=[];
    if(newRequest)alerts.push(newRequest.person.name+this.label(' 想加你为好友',' sent you a friend request'));
    if(directs.length){
      const author=state.members.find((m:Person)=>m.id===directs[0].last?.sender_id);
      alerts.push(directs.length===1&&author?author.name+this.label(' 发来一条私信',' sent you a direct message'):
        this.label('收到新私信','New direct messages'));
    }
    if(alerts.length){try{this.getUIContext().getPromptAction().showToast({message:alerts.join(' · '),duration:2400});}catch{ /* Refresh badges even if the transient window is unavailable. */ }}
  }
  private async loadState(): Promise<void> {
    const request=++this.stateRequest;
    const state = await this.api.json<PlatformState>('/state');
    if(!this.active||request<this.stateApplied)return;
    this.stateApplied=request;
    this.alertIncoming(state);
    if(this.requestView && !(state.interactions||[]).some((r:LiveRequest)=>r.id===this.requestView?.id)){this.clearRequest();}
    if(!(state.interactions||[]).length)this.liveList=false;
    if (this.ready && this.data.me.id !== state.me.id) {
      this.closeDesk();
      this.viewedImage = undefined; this.channelId = ''; this.messages = [];
    }
    this.data = state;syncSystemBars(this.context(),this.dark()); this.messages = this.messages.filter((message: Message) => message.seq > (this.channel()?.cleared_through || 0)); if (this.viewedImage && !this.imageAvailable(this.viewedImage)) this.viewedImage = undefined;
    this.api.userId = state.me.id; this.ready = true; this.online = true; this.language = state.me.language || this.language;
    if(this.desk&&!this.deskReady())this.closeDesk();
    await this.store.put('language', this.language);
    const registrationScope = this.scope();
    if (this.notificationScope !== registrationScope || Date.now() - this.lastDevice > 30000) {
      const body: DeviceBody = { id: this.settings?.installationId || '', name: (deviceInfo.marketName || deviceInfo.productModel || 'HarmonyOS').slice(0,80), platform: ('HarmonyOS ' + deviceInfo.osFullName).slice(0,80), kind: 'mobile', clientVersion:CLIENT_VERSION };
      await this.api.json<Ok>('/client-devices', 'POST', body);
      if (registrationScope !== this.scope() || this.api.userId !== state.me.id) return;
      this.notificationScope = registrationScope;
      this.lastDevice = Date.now();
    }
    this.phoneNotifications.observe(state, this.settings?.installationId || '');
    await this.loadAvatars();
  }
  private async loadAvatars(): Promise<void> {
    const scope=this.scope();
    const signature = scope + '|' + JSON.stringify(this.data.members.map((member: Person) => member.id+'|'+(member.avatarUrl || '')));
    if (signature === this.lastAvatar && (!this.avatarRetryAfter || Date.now()<this.avatarRetryAfter)) return;
    const state=this.stateApplied;
    let retry=false;
    const next: Record<string,string> = {};
    for (const member of this.data.members) if (member.avatarUrl && /^\/api\/avatars\/[a-f0-9-]{36}$/.test(member.avatarUrl)) {
      try {
        const buffer = await this.api.binary(member.avatarUrl.slice(4));
        next[member.id] = 'data:image/' + (new Uint8Array(buffer)[0] === 137 ? 'png' : new Uint8Array(buffer)[0] === 255 ? 'jpeg' : 'webp') + ';base64,' + new util.Base64Helper().encodeToStringSync(new Uint8Array(buffer));
      } catch (error) { if ((error as ApiFailure).status === 401) throw error as Error; retry=true; }
      if(!this.ready || this.scope()!==scope || this.stateApplied!==state)return;
    }
    this.avatars = next; this.lastAvatar = signature;this.avatarRetryAfter=retry?Date.now()+30000:0;
  }
  private async refresh(): Promise<void> {
    if (this.refreshing || this.busy) return;
    this.refreshing = true;
    try {
      await this.loadState();
      if(this.active&&this.ready&&this.notificationClick&&!this.busy){
        await this.act(()=>this.followNotice());return;
      }
      if (this.channelId && !this.data.channels.some((channel: Channel) => channel.id === this.channelId)) { this.channelId = ''; this.messages = []; this.detail = ''; }
      if (this.channelId && !this.detail) await this.loadMessages(false);
      if(this.channelId&&this.page==='messages'&&(!this.detail||this.detail==='chat-approvals')&&
        !this.busy&&!this.pending&&!this.targetMenu&&!this.targetLoading&&this.hasAgents()&&
        !this.channel()?.dissolved&&Date.now()>=this.nextApprovalCheck)this.reloadTargets(true);
      if (this.detail === 'help' && this.channelId) await this.openDetail('help');
      if(this.detail==='agents'){const profiles=await this.api.json<AgentProfile[]>('/agent-profiles');if(this.detail==='agents'&&this.ready)this.profiles=profiles;}
    } catch (error) { this.online = false; if ((error as ApiFailure).status === 401) this.report(error as Error); } finally { this.refreshing = false; }
  }
  private async openChat(channel: Channel): Promise<void> {
    this.visibleReadIds=[]; this.chatAtBottom=true; this.scrollLatest=true;
    this.targetEpoch++;this.targetLoading=false;this.defaultTarget=undefined;this.automatic=true;this.choosingDefault=false;this.targetHint='';
    this.executionTargets=[];this.pickedTarget=undefined;this.textOnly=false;this.targetMenu=false;this.targetReady=false;this.targetInvalid=false;
    this.approvalFresh=false;this.nextApprovalCheck=0;
    this.channelId = channel.id; this.detail = '';this.detailTrail=[]; this.text = ''; this.mentions = []; this.attachments = []; this.messages = []; this.emoji = false; this.mentionOpen = false; this.pending = undefined;
    if(this.hasAgents()){
      if(channel.kind==='direct'){
        const scope=this.scope();
        const stored=await this.store.cache(scope,'execution-'+channel.id);
        if(this.channelId!==channel.id||this.scope()!==scope)return;
        if(stored){
          const preference=JSON.parse(stored) as ExecutionPreference;
          this.defaultTarget=preference.target;
          this.textOnly=preference.mode==='chat';
          this.automatic=preference.mode==='auto';
        }
      }
      this.reloadTargets();
    }
    const saved = await this.store.cache(this.scope(), 'pending-'+channel.id);
    if(this.channelId!==channel.id)return;
    if (saved) { const pending = JSON.parse(saved) as PendingMessage; if (pending.channelId === channel.id && pending.userId === this.data.me.id) { this.pending = pending; this.text = pending.draft.body; this.mentions = pending.draft.mentions; this.attachments = pending.draft.attachments; } }
    await this.loadMessages(false);
  }
  private async loadMessages(older: boolean): Promise<void> {
    const channel = this.channelId;
    const owner = this.scope();
    const cursor = older && this.messages.length ? '?before=' + this.messages[0].seq.toString() : '';
    const latest = await this.api.json<Message[]>('/channels/' + channel + '/messages' + cursor);
    if (this.channelId !== channel || !this.ready || owner !== this.scope()) return;
    const merged = older ? latest.concat(this.messages) : this.messages.filter((item: Message) => !latest.some((newItem: Message) => newItem.id === item.id)).concat(latest);
    merged.sort((a: Message,b: Message) => a.seq - b.seq);
    const previous = this.messages.length ? this.messages[this.messages.length-1].id : ''; this.messages = merged;
    if(this.viewedImage && !this.imageAvailable(this.viewedImage)) this.viewedImage = undefined;
    if (!older && (!previous || (merged.length && previous !== merged[merged.length-1].id && (this.chatAtBottom || merged[merged.length-1].sender_id===this.data.me.id)))) this.scrollLatest=true;
    if(!older&&merged.length)await this.seeConversation(channel,merged[merged.length-1].id);
  }
  private async seeConversation(channel:string,messageId:string):Promise<void>{
    if(this.viewedImage||!this.active||!this.ready||this.seeing||this.page!=='messages'||this.detail||this.targetMenu||this.liveList||this.channelId!==channel)return;
    const key=this.data.me.id+':'+channel+':'+messageId;if(this.seenKey===key)return;
    this.seeing=true;try{const body:SeenBody={messageId};await this.api.json<Ok>('/channels/'+channel+'/seen','POST',body);this.seenKey=key;await this.loadState();}catch{}finally{this.seeing=false;}
  }
  private textChanged(next: string): void {
    if (this.pending) return;
    this.mentions = rebaseMentions(this.text,next,this.mentions); this.text = next;
    const before = next.slice(0,this.caret || next.length); const match = /(?:^|\s)@([^\s@]*)$/.exec(before);
    this.mentionOpen = !!match; this.mentionStart = match ? before.length-match[1].length-1 : -1;
  }
  private mention(member?: Person): void {
    if (this.pending) return;
    const label = '@' + (member ? member.name : this.label('所有人','everyone'));
    const start = this.mentionStart >= 0 ? this.mentionStart : this.text.length; const end = this.mentionStart >= 0 ? this.caret || this.text.length : this.text.length;
    const next = this.text.slice(0,start)+label+' '+this.text.slice(end);
    const retained = rebaseMentions(this.text,next,this.mentions);
    const mention: Mention = { kind: member ? 'member' : 'all', memberId: member?.id, start, end: start+label.length };
    this.text = next; this.mentions = retained.concat([mention]); this.mentionOpen = false; this.mentionStart = -1; this.caret = start+label.length+1; this.input?.caretPosition(this.caret);
  }
  private blockedDirect():boolean{return this.channel()?.kind==='direct'&&this.channel()?.canMessage===false;}
  private async send(): Promise<void> {
    if(this.blockedDirect())return;
    if (!this.text.trim() && !this.attachments.length) return;
    const pending: PendingMessage = this.pending || { channelId: this.channelId, userId: this.data.me.id, requestId: util.generateRandomUUID(true), draft: { body: this.text, mentions: this.mentions, attachments: this.attachments } };
    if(!this.pending && this.hasAgents()){
      if(!this.targetReady||this.targetLoading)throw new Error(this.label('请先刷新并核对执行方式','Refresh and check the execution mode first.'));
      if(this.targetInvalid)throw new Error(this.label('执行目标已变更，请重新选择','Execution target changed. Choose again.'));
      if(this.textOnly)pending.discussionOnly=true;
      if(!this.pickedTarget&&!this.textOnly&&this.requiresProject()){
        this.openTargets();
        return;
      }
      const chosen=this.effectiveTarget();
      if(chosen){
        if(!chosen.online)throw new Error(this.label('所选电脑离线，请刷新或重新选择','The selected computer is offline.'));
        const target:TargetKey={agentId:chosen.agentId,workspaceId:chosen.workspaceId,grantVersion:chosen.grantVersion};
        pending.computerTarget=target;
      }
    }
    this.pending = pending; await this.store.cache(this.scope(),'pending-'+pending.channelId,JSON.stringify(pending));
    const body: SendMessage = sendPayload(pending);
    try{await this.api.json<Message>('/channels/'+pending.channelId+'/messages','POST',body);}
    catch(e){
      if((e as ApiFailure).status===409){
        await this.store.cache(this.scope(),'pending-'+pending.channelId,'');
        this.pending=undefined;this.targetMenu=this.hasAgents();await this.reloadTargets();
      }
      throw e as Error;
    }
    await this.store.cache(this.scope(),'pending-'+pending.channelId,'');
    this.pending = undefined; this.text = ''; this.mentions = []; this.attachments = []; this.emoji = false; await this.loadMessages(false); await this.loadState();
  }
  private async authenticate(): Promise<void> {
    if(this.authMode==='login') { const body:LoginBody={name:this.email,password:this.password};await this.api.json<Ok>('/login','POST',body); }
    else if(this.authMode==='reset') { const body:ResetBody={email:this.email,code:this.code,newPassword:this.password};await this.api.json<Ok>('/auth/password/reset','POST',body);this.authMode='login';this.password='';this.code='';return; }
    else if(this.authStep===0) { const body:EmailBody={email:this.email,purpose:'signup'};await this.api.json<Ok>('/auth/email/code','POST',body);this.resendSeconds=60;this.authStep=1;return; }
    else if(this.authStep===1) { const body:RegistrationVerify={email:this.email,code:this.code};const proof=await this.api.json<RegistrationProof>('/auth/register/verify','POST',body);this.registrationToken=proof.registrationToken;this.code='';this.authStep=2;return; }
    else { const body:RegistrationBody={email:this.email,password:this.password,registrationToken:this.registrationToken,language:this.language};await this.api.json<Ok>('/auth/register','POST',body); }
    this.password='';this.confirmPassword='';this.code='';this.registrationToken='';this.authStep=0;this.page='messages';this.detail='';this.detailTrail=[];this.channelId='';await this.loadState();
  }
  private chooseAuth(mode:string):void {this.authMode=mode;this.authStep=0;this.error='';this.password='';this.code='';this.registrationToken='';}
  private async createChat(): Promise<void> {
    if (!this.selected.length) throw new Error(this.label('请选择成员','Choose a member'));
    const body: ChannelBody = { name:this.direct?this.person(this.selected[0]).name:this.groupName,kind:this.direct?'direct':'group',members:this.selected };
    const result=await this.api.json<ChannelCreated>('/channels','POST',body); await this.loadState();
    const channel=this.data.channels.find((item:Channel)=>item.id===result.id); if(channel) await this.openChat(channel);
  }
  private async messageFriend(id:string):Promise<void> {
    const body:ChannelBody={name:this.person(id).name,kind:'direct',members:[id]};
    const result=await this.api.json<ChannelCreated>('/channels','POST',body);
    await this.loadState();
    const channel=this.data.channels.find((item:Channel)=>item.id===result.id);
    if(channel){this.detail='';this.page='messages';await this.openChat(channel);}
  }
  private async inviteFriend(id:string):Promise<void> {
    const body:ChannelMembersBody={add:[id],remove:[]};
    await this.api.json<Ok>('/channels/'+this.channelId+'/members','POST',body);
    await this.loadState();
  }
  private async openDetail(detail:string):Promise<void> {
    this.goDetail(detail);
    if(detail==='devices') { this.devices=await this.api.json<ClientDevice[]>('/client-devices'); this.runners=await this.api.json<RunnerDevice[]>('/devices'); }
    else if(detail==='agents') this.profiles=await this.api.json<AgentProfile[]>('/agent-profiles');
    else if(detail==='tasks') this.tasks=await this.api.json<NativeTask[]>('/tasks?channelId='+this.channelId);
    else if(detail==='help') { this.helpItems=await this.api.json<NativeHelp[]>('/channels/'+this.channelId+'/help'); const agreement=await this.api.json<NativeAgreement>('/channels/'+this.channelId+'/automation');this.helpAgents=agreement.value.handoffAgents||[];this.helpCanManage=agreement.canManage; }
    else if(detail==='memories') {
      const saved=await this.store.cache(this.scope(),'memories'); if(saved) this.memories=(JSON.parse(saved) as MemoryList).items;
      const list=await this.api.json<MemoryList>('/memories'); this.memories=list.items; await this.store.cache(this.scope(),'memories',JSON.stringify(list));
    }
  }
  private async preference(mode:string,accent:string,theme:string=this.data.appearance.theme||'classic'):Promise<void> {
    const body:Appearance={mode,accent,theme,reduceTransparency:this.data.appearance.reduceTransparency,reduceMotion:this.data.appearance.reduceMotion,version:this.data.appearance.version};
    await this.api.json<Appearance>('/preferences','PUT',body); await this.loadState();
  }
  private async signout():Promise<void> {
    this.resetNotifications();
    await this.api.json<Ok>('/logout','POST'); await this.api.clear(); this.ready=false; this.channelId=''; this.detail=''; this.password=''; this.messages=[]; this.memories=[]; this.avatars={}; this.lastAvatar='';this.chooseAuth('login');this.page='messages';this.detailTrail=[];
  }
  private async disconnect():Promise<void>{
    this.resetNotifications();
    try{if(this.ready)await this.api.json<Ok>('/logout','POST');}catch(_error){}
    await this.api.clear();
    const settings:NativeSettings={origin:'',allowLan:false,installationId:this.settings?.installationId||util.generateRandomUUID(true)};
    await this.store.put('connection',JSON.stringify(settings));this.settings=settings;this.origin='';this.allowLan=false;this.ready=false;this.detail='';this.channelId='';this.messages=[];this.memories=[];this.avatars={};this.pending=undefined;this.password='';this.email='';this.confirmPassword='';this.registrationToken='';
  }
  private goDetail(next:string):void {
    this.reviewKey = '';
    if (next === 'software-access' || next === 'computer-access' || next === 'command-permissions' || next === 'computer-approvals') {
      this.accessAgent = '';
      this.accessFolder = '';
    }
    if (this.detail && this.detail !== next) this.detailScroll.scrollEdge(Edge.Top);
    if(this.detail&&this.detail!==next)this.detailTrail=this.detailTrail.concat([this.detail]);
    this.detail=next;this.error='';
  }
  private backDetail():void {
    if(this.detail==='work-sessions'&&this.workEditor){
      this.getUIContext().showAlertDialog({title:this.label('放弃本次编辑？','Discard this draft?'),
        message:this.label('尚未保存的内容会丢失。','Unsaved changes will be lost.'),
        primaryButton:{value:this.label('继续编辑','Keep editing'),action:()=>{}},
        secondaryButton:{value:this.label('放弃','Discard'),action:()=>{this.workEditor='';}}});
      return;
    }
    if (this.detail === 'software-access' || this.detail === 'computer-access' || this.detail === 'command-permissions') {
      this.detailScroll.scrollEdge(Edge.Top);
      if (this.accessAgent) {
        this.accessAgent = '';
        if (this.detail === 'software-access') this.accessFolder = '';
        return;
      }
      if (this.accessFolder) { this.accessFolder = ''; return; }
    }
    if(this.detailTrail.length){this.detail=this.detailTrail[this.detailTrail.length-1];this.detailTrail=this.detailTrail.slice(0,-1);}else{this.detail='';}
    this.error='';
  }
  private explain(title:string,message:string):void {
    this.getUIContext().showAlertDialog({title,message,autoCancel:true,confirm:{value:this.label('知道了','Got it'),action:()=>{}}});
  }
  @Builder private hint(zh:string,en:string) {
    Text(this.label(zh,en)).fontSize(14).lineHeight(21).fontColor(this.listMuted()).width('100%').textAlign(TextAlign.Start)
  }
  @Builder private sectionLabel(zh:string,en:string) {
    Text(this.label(zh,en)).fontSize(13).fontWeight(FontWeight.Medium).fontColor(this.dark()?'#B3C2DB':'#566882').width('100%').textAlign(TextAlign.Start).padding({left:4,top:12,bottom:2})
  }
  @Builder private emptyState(zh:string,en:string) {
    Column({space:10}){Image($r('app.media.brand_logo')).invert(this.dark()?1:0).width(64).height(64).objectFit(ImageFit.Contain);Text(this.label(zh,en)).fontSize(15).fontColor(this.listMuted()).textAlign(TextAlign.Center).width('100%')}.width('100%').padding({top:48,bottom:48,left:24,right:24})
  }
  @Builder private avatar(member:Person,size:number=42) {
    if(member.kind==='agent'||member.provider){
      AgentAvatar({name:member.name,provider:member.provider||'',portrait:this.avatars[member.id]||'',diameter:size,dark:this.dark(),accent:this.accent()})
    }else{
    Stack() {
      if(this.avatars[member.id]) { Image(this.avatars[member.id]).width(size).height(size).objectFit(ImageFit.Cover) }
      else if(member.kind==='group') { Image($r('app.media.group')).width(size*0.6).height(size*0.6) }
      else { Text(member.name.slice(0,1)).fontSize(size*0.42).fontColor(this.accent()).fontWeight(FontWeight.Medium) }
    }.width(size).height(size).borderRadius(size/2).clip(true).backgroundColor(this.dark()?'#304560':'#DFEAFF').accessibilityText(member.name)
    }
  }
  @Builder private action(zh:string,en:string,click:()=>void) { Button(this.label(zh,en)).fontSize(14).fontColor(this.listAction()).backgroundColor(Color.Transparent).constraintSize({minHeight:44,maxWidth:'100%'}).enabled(!this.busy).onClick(click) }
  @Builder private header(title:string,back:()=>void) {
    Row({space:8}) {
      Button('‹').fontSize(30).fontColor(this.accent()).backgroundColor(Color.Transparent).width(40).height(44).accessibilityText(this.label('返回','Back')).onClick(back)
      Text(this.detail?this.detailTitle():title).fontSize(20).fontWeight(FontWeight.Bold).fontColor(this.palette(5)).layoutWeight(1).maxLines(1).textOverflow({overflow:TextOverflow.Ellipsis}).textAlign(TextAlign.Start)
    }.height(60).width('100%').padding({left:8,right:20}).alignItems(VerticalAlign.Center).backgroundColor(this.pageBackground())
  }
  @Builder private setting(zh:string,en:string,click:()=>void) {
    Row({space:12}) { Text(this.label(zh,en)).fontSize(16).fontColor(this.palette(5)).layoutWeight(1).textAlign(TextAlign.Start); Text('›').fontSize(23).fontColor(this.listMuted()) }.padding({left:18,right:18,top:17,bottom:17}).width('100%').constraintSize({minHeight:56}).backgroundColor(this.surface()).borderRadius(16).onClick(click)
  }
  @Builder private connectionHelp() {
    Text(this.label('暂时连不上千机？','Can’t connect to Qianji?')).fontSize(20).fontWeight(FontWeight.Bold).fontColor(this.palette(5)).width('100%')
    this.hint('检查手机网络，再试一次。要在手机上看到电脑的消息，请用同一个账号登录。','Check your connection and try again. Sign in with the same account on both devices to see your messages.')
    Button(this.label('返回登录','Back to sign in')).height(48).width('100%').borderRadius(14).backgroundColor(this.accent()).onClick(()=>{this.backDetail();})
    this.sectionLabel('其他连接方式','Other connections')
    this.setting('服务器设置','Server settings',()=>{this.goDetail('connection');})
    this.hint('只有使用自建服务时才需要更改地址。','Only change this if you use a private server.')
  }
  @Builder private connectionForm() {
    Text(this.label('服务器地址','Server address')).fontSize(26).fontWeight(FontWeight.Bold).fontColor(this.palette(5))
    this.hint('只连接你信任的服务器。连接前请核对完整地址。','Use a server you trust. Check its full address before connecting.')
    this.action('连接说明','About connections',()=>{this.explain(this.label('服务器地址','Server address'),this.label('填写管理员提供的 HTTPS 地址，不用加 /api。手机和电脑连接同一个服务器后，消息和记忆才能同步。','Enter the HTTPS root address from your administrator, without /api. Use the same server to sync messages and memory.'));})
    TextInput({placeholder:'https://qianji.example.org',text:this.origin}).fontColor(this.palette(5)).placeholderColor(this.listMuted()).backgroundColor(this.surface()).type(InputType.URL).onChange((value:string)=>{this.origin=value;}).enabled(!this.busy)
    Row() { Text(this.label('允许局域网 HTTP','Allow local HTTP')).layoutWeight(1).fontColor(this.palette(5)); Toggle({type:ToggleType.Switch,isOn:this.allowLan}).onChange((value:boolean)=>{this.allowLan=value;}) }.margin({top:18,bottom:10})
    if(this.allowLan) { Text(this.label('仅限可信局域网，HTTP 不加密消息或密码。','Only on a trusted LAN. HTTP does not encrypt messages or passwords.')).fontSize(13).fontColor('#D38A28') }
    Button(this.label('连接','Connect')).width('100%').backgroundColor(this.accent()).enabled(!this.busy).margin({top:24}).onClick(()=>{this.act(()=>this.connect());})
    if(this.settings?.origin){
      this.action('断开当前服务器','Disconnect server',()=>{this.act(()=>this.disconnect());})
      Text(this.label('只断开这台设备，服务器上的项目和任务会保留。','Only disconnects this client. Projects and tasks remain on the server.')).fontSize(12).fontColor(this.listMuted())
    }
  }
  @Builder private authFieldLabel(zh:string,en:string) {
    Text(this.label(zh,en)).fontSize(14).fontColor(this.palette(5)).width('100%').textAlign(TextAlign.Start).margin({top:20,bottom:8})
  }
  @Builder private authNavigation() {
    Row() {
      if(this.authMode!=='login') {
        Button('‹').width(44).height(44).fontSize(30).fontColor(this.accent()).backgroundColor(this.surface()).accessibilityText(this.label('返回','Back')).enabled(!this.busy).onClick(()=>{if(this.authStep>0){this.authStep=0;this.password='';this.registrationToken='';this.error='';}else{this.chooseAuth('login');}})
      } else { Blank().width(44).height(44) }
      Blank().layoutWeight(1)
      Button(this.language==='en'?'中文':'EN').fontSize(14).height(44).padding({left:12,right:12}).fontColor(this.accent()).backgroundColor(this.surface()).onClick(()=>{this.language=this.language==='en'?'zh-CN':'en';})
    }.width('100%').height(60).padding({left:24,right:24,top:8,bottom:4}).alignItems(VerticalAlign.Center)
  }
  @Builder private loginForm() {
    Row({space:10}){Image($r('app.media.brand_logo')).invert(this.dark()?1:0).width(48).height(48).objectFit(ImageFit.Contain);Text(this.label('千机','Qianji')).fontSize(17).fontWeight(FontWeight.Medium).fontColor(this.palette(5)).flexShrink(1)}.width('100%').justifyContent(FlexAlign.Center).margin({bottom:24})
    Text(this.authMode==='login'?this.label('欢迎回来','Welcome back'):this.authMode==='reset'?this.label('找回密码','Reset password'):this.authStep===0?this.label('创建你的账号','Create your account'):this.authStep===1?this.label('验证你的邮箱','Verify your email'):this.label('设置登录密码','Choose a password')).fontSize(28).fontWeight(FontWeight.Bold).fontColor(this.palette(5)).width('100%').textAlign(TextAlign.Center)
    Text(this.authMode==='login'?this.label('发消息给智能体，让已授权的电脑帮你处理任务。','Message an agent to run tasks on a computer you authorize.'):this.authMode==='reset'?this.label('先获取邮箱验证码，再设置新密码。','Get an email code, then choose a new password.'):this.authStep===1?this.label('输入发送至 '+this.email+' 的六位验证码','Enter the six-digit code sent to '+this.email):this.authStep===2?this.label('最后一步，设置 8–12 位密码即可开始。','One last step. Choose an 8–12 character password.'):this.label('填写邮箱，下一步验证身份。','Enter your email. We’ll send a verification code.')).fontSize(14).lineHeight(22).fontColor(this.listMuted()).width('100%').textAlign(TextAlign.Center).margin({top:10,bottom:12})
    if(this.authMode==='login'||this.authMode==='reset'||this.authStep===0){
      this.authFieldLabel('邮箱','Email')
      TextInput({placeholder:'you@example.com',text:this.email}).fontColor(this.palette(5)).placeholderColor(this.listMuted()).backgroundColor(this.surface()).type(InputType.Email).height(48).borderRadius(12).padding({left:14,right:14}).width('100%').onChange((value:string)=>{this.email=value;}).enabled(!this.busy)
    }
    if(this.authMode==='register'&&this.authStep===1||this.authMode==='reset'){
      this.authFieldLabel('邮箱验证码','Email code')
      TextInput({placeholder:'000000',text:this.code}).fontColor(this.palette(5)).placeholderColor(this.listMuted()).backgroundColor(this.surface()).type(InputType.Number).height(52).borderRadius(12).fontSize(24).maxLength(6).padding({left:14,right:14}).width('100%').onChange((value:string)=>{this.code=value.replace(/[^0-9]/g,'');}).enabled(!this.busy)
      if(this.authMode==='register'){Button(this.resendSeconds>0?this.label(this.resendSeconds.toString()+' 秒后重新发送','Resend in '+this.resendSeconds.toString()+'s'):this.label('重新发送验证码','Resend code')).height(40).fontSize(13).fontColor(this.accent()).backgroundColor(Color.Transparent).enabled(!this.busy&&this.resendSeconds===0).onClick(()=>{this.act(async()=>{const body:EmailBody={email:this.email,purpose:'signup'};await this.api.json<Ok>('/auth/email/code','POST',body);this.resendSeconds=60;});})}
      if(this.authMode==='reset'){this.action('获取验证码','Send code',()=>{this.act(async()=>{const body:EmailBody={email:this.email,purpose:'reset'};await this.api.json<Ok>('/auth/email/code','POST',body);this.error=this.label('验证码已发送，请检查邮箱。','Check your email for the verification code.');});})}
    }
    if(this.authMode==='login'||this.authMode==='reset'||this.authStep===2){
      this.authFieldLabel(this.authMode==='login'?'密码':'设置密码',this.authMode==='login'?'Password':'New password')
      TextInput({placeholder:this.authMode==='login'?this.label('请输入密码','Enter your password'):this.label('8–12 位字符','8–12 characters'),text:this.password}).fontColor(this.palette(5)).placeholderColor(this.listMuted()).backgroundColor(this.surface()).type(this.passwordVisible?InputType.Normal:InputType.Password).showPasswordIcon(false).height(48).borderRadius(12).padding({left:14,right:14}).width('100%').maxLength(this.authMode==='login'?128:12).onChange((value:string)=>{this.password=value;}).enabled(!this.busy)
      Row(){this.action(this.passwordVisible?'隐藏密码':'显示密码',this.passwordVisible?'Hide password':'Show password',()=>{this.passwordVisible=!this.passwordVisible;})}.width('100%').justifyContent(FlexAlign.End)
    }
    Button(this.authMode==='login'?this.label('登录','Sign in'):this.authMode==='reset'?this.label('重设密码','Reset password'):this.authStep===0?this.label('获取验证码','Send code'):this.authStep===1?this.label('验证并继续','Verify and continue'):this.label('创建账号并进入','Create account')).width('100%').height(48).borderRadius(14).fontSize(16).fontWeight(FontWeight.Medium).backgroundColor(this.accent()).enabled(!this.busy).margin({top:28,bottom:16}).onClick(()=>{this.act(()=>this.authenticate());})
    if(this.authMode==='login'){
      Row(){this.action('忘记密码？','Forgot password?',()=>{this.chooseAuth('reset');})}.justifyContent(FlexAlign.Center).width('100%')
      Row({space:4}){Text(this.label('还没有账号？','New here?')).fontSize(14).fontColor(this.listMuted());this.action('注册','Create account',()=>{this.chooseAuth('register');})}.justifyContent(FlexAlign.Center).width('100%').margin({top:8})
    }
      if(this.authMode==='login'){
        if(this.api.origin){
          Text(this.api.origin).fontSize(13).fontColor(this.listMuted()).width('100%').textAlign(TextAlign.Center).wordBreak(WordBreak.BREAK_ALL)
        }
        Row(){this.action('连接帮助','Connection help',()=>{this.chooseAuth('login');this.goDetail('connection-help');})}.justifyContent(FlexAlign.Center).width('100%')
      }
  }
  private listMuted():string{return this.palette(6);}
  private listAction():string{return this.palette(7);}
  private orderedChannels():Channel[]{
    const needle=this.search.trim().toLowerCase();
    return this.data.channels.filter((c:Channel)=>this.channelName(c).toLowerCase().includes(needle))
      .sort((a:Channel,b:Channel)=>(b.last?Date.parse(b.last.created):0)-(a.last?Date.parse(a.last.created):0));
  }
  private channelTime(c:Channel):string{
    if(!c.last)return '';
    const time=new Date(c.last.created);
    if(time.toDateString()===new Date().toDateString())return time.getHours().toString().padStart(2,'0')+':'+time.getMinutes().toString().padStart(2,'0');
    const yesterday=new Date();
    yesterday.setDate(yesterday.getDate()-1);
    if(time.toDateString()===yesterday.toDateString())return this.label('昨天','Yesterday');
    return time.toLocaleDateString(this.language==='en'?'en-SG':'zh-CN',{month:'short',day:'numeric'});
  }
  private preview(c:Channel):string{
    if(!c.last)return this.label('开始聊天','Start a conversation');
    const prefix=c.kind==='group'?this.person(c.last.sender_id).name+this.label('：',': '):'';
    return prefix+(c.last.body.trim().replace(/\s+/g,' ')||this.label('[附件]','[Attachment]'));
  }
  private conversationKey(c:Channel):string{
    const p=this.channelPerson(c);
    return [c.id,c.last?.created||'',(c.unread||0).toString(),p.name,p.provider||'',p.avatarUrl||'',this.channelId===c.id?'current':'',this.language].join('|');
  }
  @Builder private countBadge(count:number){
    Text(count>99?'99+':count.toString()).fontSize(11).fontWeight(FontWeight.Medium).fontColor(Color.White)
      .constraintSize({minWidth:19,minHeight:19}).textAlign(TextAlign.Center).padding({left:5,right:5,top:1,bottom:1})
      .backgroundColor('#D7384A').borderRadius(12).accessibilityText(count.toString()+this.label(' 条未读',' unread'))
  }
  @Builder private messageHeader(){
    Row({space:8}){
      Text(this.label('消息','Messages')).fontSize(28).fontWeight(FontWeight.Bold).fontColor(this.palette(5)).layoutWeight(1)
      Button(){
        SymbolGlyph($r('sys.symbol.person_badge_plus')).fontSize(22).fontColor([this.listAction()])
      }.width(44).height(44).backgroundColor(this.surface()).accessibilityText(this.label('添加好友','Add friends'))
        .onClick(()=>{this.goDetail('friends-add');})
      Button(){
        SymbolGlyph($r('sys.symbol.square_and_pencil')).fontSize(21).fontColor([this.listAction()])
      }.width(44).height(44).backgroundColor(this.surface()).accessibilityText(this.label('发起会话','New conversation'))
        .onClick(()=>{this.goDetail('create');this.selected=[];this.groupName='';this.direct=true;})
    }.padding({left:20,right:16,top:16,bottom:14}).width('100%')
    Row({space:8}){
      SymbolGlyph($r('sys.symbol.magnifyingglass')).fontSize(18).fontColor([this.listMuted()])
      TextInput({placeholder:this.label('搜索会话','Search conversations'),text:this.search}).fontColor(this.palette(5)).fontSize(15)
        .placeholderColor(this.listMuted()).backgroundColor(Color.Transparent).padding(0).height(44).layoutWeight(1)
        .onChange((value:string)=>{this.search=value;})
      if(this.search){
        Button(){SymbolGlyph($r('sys.symbol.xmark_circle')).fontSize(18).fontColor([this.listMuted()])}
          .width(44).height(44).backgroundColor(Color.Transparent).accessibilityText(this.label('清除搜索','Clear search')).onClick(()=>{this.search='';})
      }
    }.margin({left:16,right:16,bottom:10}).padding({left:14,right:4}).borderRadius(15).backgroundColor(this.surface())
  }
  @Builder private requestsRow(){
    Row({space:12}){
      Stack(){SymbolGlyph($r('sys.symbol.person_badge_plus')).fontSize(22).fontColor([this.listAction()])}
        .width(40).height(40).borderRadius(14).backgroundColor(this.dark()?'#304866':'#E7F0FF')
      Column({space:5}){
        Text(this.label('好友申请','Friend requests')).fontSize(16).fontWeight(FontWeight.Medium).fontColor(this.palette(5)).width('100%')
        Text((this.data.social?.incoming[0]?.person.name||'')+((this.data.social?.incoming.length||0)>1?this.label(' 等人想加你为好友',' and others want to connect'):this.label(' 想加你为好友',' wants to connect')))
          .fontSize(13).fontColor(this.listMuted()).maxLines(1).textOverflow({overflow:TextOverflow.Ellipsis}).width('100%')
      }.layoutWeight(1)
      Text((this.data.social?.incoming.length||0).toString()+this.label(' 待处理',' pending')).fontSize(13).fontColor(this.listAction())
      SymbolGlyph($r('sys.symbol.chevron_right')).fontSize(13).fontColor([this.listMuted()])
    }.padding({top:12,bottom:12,left:14,right:14}).margin({left:16,right:16,bottom:8})
      .backgroundColor(this.surface()).borderRadius(16).focusable(true).accessibilityGroup(true).onClick(()=>{this.goDetail('friends-requests');})
  }
  @Builder private channelList() {
    Column(){
      this.messageHeader()
      if(this.data.social?.incoming.length&&!this.search){this.requestsRow()}
      if(!this.orderedChannels().length){
        this.emptyState(this.search?'未找到相关会话':'还没有会话',this.search?'No matching conversations':'No conversations yet')
      }
      List({space:2}){
        ForEach(this.orderedChannels(),(channel:Channel)=>{
          ListItem(){Row({space:12}){
            this.avatar(this.channelPerson(channel),48)
            Column({space:7}){
              Row({space:10}){
                Text(this.channelName(channel)).fontSize(16).fontWeight(channel.unread?FontWeight.Bold:FontWeight.Medium)
                  .fontColor(this.palette(5)).maxLines(1).textOverflow({overflow:TextOverflow.Ellipsis}).layoutWeight(1)
                if(channel.last){Text(this.channelTime(channel)).fontSize(12).fontColor(this.listMuted())}
              }.width('100%')
              Row({space:8}){
                Text(this.preview(channel)).fontSize(14).fontColor(channel.unread?this.foreground():this.listMuted()).maxLines(1)
                  .textOverflow({overflow:TextOverflow.Ellipsis}).layoutWeight(1)
                if(channel.unread){this.countBadge(channel.unread)}
              }.width('100%').constraintSize({minHeight:19})
            }.layoutWeight(1).alignItems(HorizontalAlign.Start)
          }.padding({top:12,bottom:12,left:12,right:12}).width('100%').borderRadius(18)
            .backgroundColor(this.channelId===channel.id?(this.palette(4)):Color.Transparent)
            .focusable(true).accessibilityGroup(true).onClick(()=>{this.act(()=>this.openChat(channel));})}
        },(channel:Channel)=>this.conversationKey(channel))
      }.layoutWeight(1).width('100%').padding({left:8,right:8})
      if(!this.online){ Text(this.label('连接暂时中断，正在重连','Connection interrupted. Reconnecting…')).fontSize(12).fontColor('#D38A28').padding(12) }
    }.layoutWeight(1).width('100%')
  }
  private messageParts(message:Message):string[] {
    const out:string[]=[];let cursor=0;
    for(const mention of message.mentions.slice().sort((a:Mention,b:Mention)=>a.start-b.start)) {out.push(message.body.slice(cursor,mention.start));out.push(message.body.slice(mention.start,mention.end));cursor=mention.end;}
    out.push(message.body.slice(cursor));return out;
  }
  private observeRead(message:Message,visible:boolean):void {
    this.visibleReadIds=this.visibleReadIds.filter((id:string)=>id!==message.id);
    if(visible&&message.sender_id!==this.data.me.id)this.visibleReadIds.push(message.id);
    clearTimeout(this.readTimer);this.readTimer=setTimeout(()=>{this.flushReads();},350);
  }
  private async flushReads():Promise<void> {
    if(this.viewedImage||!this.active||!this.ready||this.reading||this.page!=='messages'||this.detail||this.targetMenu||this.liveList||!this.channelId)return;
    const channel=this.channelId;
    const ids=this.visibleReadIds.filter((id:string)=>this.messages.some((message:Message)=>message.id===id&&message.reads?.some((read:MessageRead)=>read.memberId===this.data.me.id&&read.readAt===null))).slice(0,100);
    if(!ids.length)return;
    this.reading=true;
    try{await this.api.json<Ok>('/channels/'+channel+'/read','POST',{messageIds:ids} as ReadMessagesBody);await this.refresh();}catch{}finally{this.reading=false;if(this.active){clearTimeout(this.readTimer);this.readTimer=setTimeout(()=>{this.flushReads();},1500);}}
  }
  private readSummary(message:Message):string {
    const reads=message.reads||[];const n=reads.filter((read:MessageRead)=>read.readAt!==null).length;
    return n===reads.length?this.label('全部已读','Read by everyone'):n.toString()+' '+this.label('已读','read')+' · '+(reads.length-n).toString()+' '+this.label('未读','unread');
  }
  private showReads(message:Message):void {
    const reads=message.reads||[];
    const seen=reads.filter((read:MessageRead)=>read.readAt!==null).map((read:MessageRead)=>this.person(read.memberId).name).join('、')||this.label('暂无','None');
    const unseen=reads.filter((read:MessageRead)=>read.readAt===null).map((read:MessageRead)=>this.person(read.memberId).name).join('、')||this.label('暂无','None');
    this.explain(this.label('消息已读状态','Message readers'),this.label('已读','Read')+'：'+seen+'\n\n'+this.label('未读','Unread')+'：'+unseen);
  }
  private deliveryText(status:string):string {
    switch(status){
      case 'waiting_device':return this.label('请在执行电脑上打开千机并保持联网','Waiting for an online computer');
      case 'desktop_update_required':return this.label('请更新电脑客户端以启用群聊回复','Update the desktop client to enable group replies');
      case 'waiting_login':return this.label('请在电脑上登录该智能体的会员账号','Sign in to the agent on your computer');
      case 'cli_missing':return this.label('请先在这台电脑上安装智能体的连接工具','Install this agent on the computer first');
      case 'region_unavailable':return this.label('服务暂不支持当前网络地区','Service unavailable in the current network region');
      case 'model_unavailable':return this.label('所选模型暂不可用','The selected model is unavailable');
      case 'quota_unknown':return this.label('无法确认会员额度','Subscription quota could not be verified');
      case 'quota_exhausted':return this.label('会员额度已用完','Subscription quota exhausted');
      case 'login_required':return this.label('请在电脑上登录该智能体的会员账号','Sign in to the agent on your computer');
      case 'discussion_limit':return this.label('本轮回复次数已达上限','The discussion reply limit has been reached');
      case 'adapter_unavailable':return this.label('此智能体暂时无法在群聊中回复','Group reply adapter is not ready');
      case 'queued':return this.label('已排队','Queued');
      case 'running':return this.label('正在回应','Replying');
      case 'replied':return this.label('已回应','Replied');
      case 'reply_failed':return this.label('已读，回复失败','Read; reply failed');
      case 'awaiting_approval':return this.label('等待电脑所有人在通知中批准','Waiting for owner approval; check Notifications');
      case 'permission_revoked':return this.label('电脑授权已更新或撤销，操作已停止','Computer access changed or was revoked. The action stopped.');
      case 'permission_denied':return this.label('所请求的操作未获授权','Requested action is not permitted');
      case 'workspace_boundary':return this.label('文件不在这个项目的授权范围内','The tool requested a path outside this project.');
      case 'service_rejected':return this.label('服务器未接受这次请求','The server rejected this request.');
      case 'sensitive_input_blocked':return this.label('请打开任务中的验证页面填写，勿发到聊天中','Use the dedicated verification form.');
      case 'software_not_requested':return this.label('未发起软件操作','No software action was requested.');
      case 'software_access_missing':return this.label('此目标尚未授权浏览器与软件','This target lacks browser and app access.');
      case 'tool_not_granted':return this.label('此操作超出了本次任务的授权范围','This tool is unavailable for this task.');
      case 'launch_unverified':return this.label('已请求打开，暂未确认窗口是否出现','Open requested. Window not yet confirmed.');
      case 'approval_denied':return this.label('本次软件操作或命令未获批准','This software action or command was not approved.');
      case 'execution_failed':return this.label('电脑操作未完成，请核对结果后再试','The computer action did not finish. Check the result before retrying.');
      case 'workspace_unavailable':return this.label('文件夹未登记、已移动或已变更，请在原电脑上重新选择','The folder is unregistered, moved or changed. Select it again on the original computer.');
      case 'access_check_failed':return this.label('暂时无法核实授权，请检查电脑连接','Unable to verify access right now. Check the computer connection.');
      case 'program_unavailable':return this.label('未找到执行程序','The required program was not found.');
      case 'file_unavailable':return this.label('目标文件不可用或已更改','The target file is unavailable or has changed.');
      case 'software_failed':return this.label('软件工具未能完成操作','The software tool could not complete the action.');
      case 'approval_expired':return this.label('本次审批已过期','This approval request has expired.');
      case 'operation_uncertain':return this.label('操作结果待确认，请勿重复执行','The result is uncertain. Check it before running the action again.');
      case 'action_format_invalid':return this.label('智能体未能生成可执行的操作','Invalid action format from model');
      case 'context_limit':return this.label('任务内容过多，请拆成几个步骤再试','Context limit reached; split the task');
      case 'session_unavailable':return this.label('会话暂不可用，请核对电脑与会话绑定。未另开会话。','Check the computer and session link. No new session was opened.');
      case 'session_busy':return this.label('此会话仍在运行，请稍后再试。','This session is still running. Try again later.');
      case 'step_limit':return this.label('本轮操作次数已达上限，请分段执行','Action limit reached; split the task');
      case 'connection_failed':return this.label('连接失败，请检查电脑上的智能体登录状态','Check the agent’s sign-in on your computer');
      case 'outcome_unknown':return this.label('回复状态待核对','Reply status needs checking');
      case 'expired':return this.label('等待超时，请重新发送','Request expired; send again');
      case 'not_connected':return this.label('等待智能体连接','Waiting for agent connection');
      case 'blocked':return this.label('等待执行条件','Waiting to start');
      case 'reply_timeout':return this.label('回复超时，请稍后重试','Reply timed out. Try again later.');
      case 'protocol_rejected':return this.label('无法显示回复，请更新电脑端再试','Update the desktop app to display this reply.');
      case 'private_window_open':return this.label('请先关闭电脑上的账号窗口','Close the account window on your computer first.');
      case 'vault_unavailable':return this.label('请检查电脑上的账号保险箱和授权','Check the account vault and access on your computer.');
      case 'cancelled':return this.label('任务已取消','Task cancelled');
      default:return this.label('状态待核对','Check reply status');
    }
  }
  private resetViewedImage(): void { this.viewedImage = undefined;this.expandedReply = '';this.closeDesk(); }
  private closeImage(): void {
    this.viewedImage = undefined;
    this.flushReads();
  }
  private imageAvailable(item: ViewedImage): boolean {
    return this.ready && this.scope() === item.scope && this.channelId === item.channelId &&
      this.page === 'messages' && !this.detail && !this.targetMenu && !this.liveList &&
      this.messages.some((m: Message) => m.id === item.messageId && m.channel_id === item.channelId &&
        m.attachments.some((a: Attachment) => a.id === item.file.id && a.sha256 === item.file.sha256));
  }
  private imageItem(message: Message, file: Attachment): ViewedImage {
    return { scope: this.scope(), channelId: message.channel_id, messageId: message.id, file };
  }
  @Builder private imageCard(item: ViewedImage, full: boolean) {
    ChatImage({
      api: this.api, file: item.file, full, language: this.language, foreground: this.foreground(),
      muted: this.listMuted(), link: this.listAction(), surface: this.surface(),
      current: () => this.imageAvailable(item),
      onUnauthorized: (e: Error) => { if (this.ready && !this.api.userId) this.report(e); },
      toggle: () => {
        if (full) this.closeImage();
        else if (this.imageAvailable(item)) this.viewedImage = item;
      }
    })
  }
  @Builder private replyDetails(message:Message, rows:Delivery[]) {
    if (rows.length > 1) {
      Button() {
        Row({space:6}) {
          Text(replySummary(rows,this.language==='en')).fontSize(13).fontColor(this.listAction()).layoutWeight(1).textAlign(TextAlign.Center)
          Text(this.expandedReply===message.id?'⌃':'⌄').fontSize(16).fontColor(this.listAction())
        }.padding({left:10,right:10,top:7,bottom:7})
      }.constraintSize({minHeight:40}).type(ButtonType.Normal).borderRadius(14).backgroundColor(this.surface())
        .accessibilityText(replySummary(rows,this.language==='en')+' · '+(this.expandedReply===message.id?this.label('收起回复详情','Hide reply details'):this.label('展开回复详情','Show reply details')))
        .onClick(()=>{this.expandedReply=this.expandedReply===message.id?'':message.id;})
    }
    if (rows.length===1 || (rows.length>1 && this.expandedReply===message.id)) {
      Column({space:6}) {
        ForEach(rows,(row:Delivery)=>{
          Text(this.person(row.memberId).name+' · '+this.deliveryText(row.status)).fontSize(13).lineHeight(19)
            .fontColor(this.listMuted()).wordBreak(WordBreak.BREAK_WORD)
        },(row:Delivery)=>row.memberId+':'+row.status)
      }.alignItems(HorizontalAlign.Start).padding(rows.length>1?10:0).borderRadius(12)
        .backgroundColor(rows.length>1?this.surface():Color.Transparent)
    }
  }
  @Builder private messageRow(message:Message) {
    Row({space:9}) {
      if(message.sender_id!==this.data.me.id) {
        Column(){this.avatar(this.person(message.sender_id),36)}
          .constraintSize({minHeight:44}).focusable(true).accessibilityGroup(true)
          .accessibilityText(this.person(message.sender_id).name+(this.isWorkAgent(message.sender_id)?this.label('，工作会话',', work sessions'):''))
          .onClick(()=>{this.tapParticipant(this.person(message.sender_id));})
      }
      Column({space:6}) {
        Text(this.person(message.sender_id).name+'  '+new Date(message.created).toLocaleTimeString()).fontSize(11).fontColor(this.listMuted())
        if(message.computerTarget){Text(this.targetReceipt(message.computerTarget)).fontSize(12).fontColor(this.listAction()).wordBreak(WordBreak.BREAK_ALL)}
        ForEach(message.computerTargets||[],(row:ComputerTarget)=>{Text(this.targetReceipt(row)).fontSize(12).fontColor(this.listAction()).wordBreak(WordBreak.BREAK_ALL)},(row:ComputerTarget)=>row.agentId+row.workspaceId)
        if(message.body) { Text(){ForEach(this.messageParts(message),(part:string,index:number)=>{Span(part).fontColor(index%2===1?this.accent():this.foreground())})}.fontSize(16).lineHeight(24).copyOption(CopyOptions.LocalDevice).padding(12).backgroundColor(message.sender_id===this.data.me.id?(this.palette(4)):this.surface()).borderRadius(17) }
        ForEach(message.attachments, (file: Attachment) => {
          if (isChatImage(file)) {
            this.imageCard(this.imageItem(message, file), false)
          } else {
            Row({space:10}){ Text('▤').fontSize(28).fontColor(this.accent()); Column({space:4}){Text(file.name).fontColor(this.palette(5)).maxLines(2).fontSize(14);Text(Math.ceil(file.size/1024).toString()+' KB · '+this.label('保存文件','Save file')).fontColor(this.listMuted()).fontSize(12)}.alignItems(HorizontalAlign.Start).layoutWeight(1) }.padding(14).borderRadius(16).backgroundColor(this.surface()).onClick(()=>{this.act(()=>saveAttachment(this.context(),this.api,file));})
          }
        }, (file: Attachment) => file.id + ':' + file.sha256)
        if((message.reads||[]).length){Text(this.readSummary(message)).fontSize(12).fontColor(this.listMuted()).padding({top:5,bottom:5}).onClick(()=>{this.showReads(message);})}
        ForEach(messageApprovals(this.data.approvalLinks||[],message.id,message.sender_id),(link:ApprovalLink)=>{
          if(approvalExplanation(link.approvalReason||'',this.language)){
            Text(approvalExplanation(link.approvalReason||'',this.language)).fontSize(13).lineHeight(19).fontColor(this.listMuted())
          }
          Button(this.person(link.agentId).name+' · '+this.label('查看这条申请','Review request'))
            .height(44).fontSize(13).fontColor(this.listAction()).backgroundColor(this.surface()).enabled(!this.busy)
            .onClick(()=>{this.openPendingApprovals(link.key);})
        },(link:ApprovalLink)=>link.key)
        ForEach((this.data.interactions||[]).filter((req:LiveRequest)=>req.sourceMessageId===message.id),(req:LiveRequest)=>{
          Button(req.agentName+' · '+this.requestLabel(req.kind)).height(44).fontSize(13).fontColor(Color.White)
            .backgroundColor(this.accent()).enabled(!this.busy).onClick(()=>{this.liveList=true;this.act(()=>this.showRequest(req));})
        },(req:LiveRequest)=>req.id)
        this.replyDetails(message,replyRows(message.deliveries))
        ForEach(message.deliveries.filter((delivery:Delivery)=>inlineReceipt(delivery.status)&&
          !(delivery.status==='awaiting_approval'&&(this.data.approvalLinks||[]).some((link:ApprovalLink)=>
            link.sourceMessageId===message.id&&link.agentId===delivery.memberId))),(delivery:Delivery)=>{
          if(delivery.status==='awaiting_approval'&&this.data.approvalLinks===undefined&&(this.data.me.computerPending||0)>0){
            Button(this.person(delivery.memberId).name+' · '+this.label('查看待审批请求','Review pending approvals'))
              .height(44).fontSize(13).fontColor(this.listAction()).backgroundColor(this.surface()).onClick(()=>{this.openPendingApprovals();})
          }else{
            Text(this.person(delivery.memberId).name+' · '+this.deliveryText(delivery.status)).fontSize(13).lineHeight(19).fontColor(this.listMuted())
          }
        },(delivery:Delivery)=>delivery.memberId+delivery.status)
        if(this.channel()?.kind==='group'&&!this.channel()?.dissolved&&message.sender_id===this.data.me.id&&!message.mentions.length&&this.data.members.some((person:Person)=>person.kind==='agent'&&this.channel()?.members.includes(person.id))&&!message.deliveries.some((delivery:Delivery)=>this.person(delivery.memberId).kind==='agent')){Button(this.label('邀请智能体回应','Invite agents to respond')).fontSize(12).fontColor(this.accent()).backgroundColor(Color.Transparent).enabled(!this.busy).onClick(()=>{this.act(async()=>{await this.api.json<Ok>('/discussions/request-replies','POST',{messageId:message.id} as ReplyRequest);await this.loadMessages(false);});})}
      }.alignItems(message.sender_id===this.data.me.id?HorizontalAlign.End:HorizontalAlign.Start).layoutWeight(1)
      if(message.sender_id===this.data.me.id) { this.avatar(this.person(message.sender_id),36) }
    }.width('100%').alignItems(VerticalAlign.Top).margin({bottom:20}).onAreaChange((oldArea:Area,area:Area)=>{this.messageHeights[message.id]=Number(area.height);const h=this.messageHeights[message.id];this.observeRead(message,(this.messageRatios[message.id]||0)*h>=Math.min(24,h/2));}).onVisibleAreaChange([0,0.0001,0.001,0.01,0.05,0.1,0.25,0.5,1],(visible:boolean,ratio:number)=>{this.messageRatios[message.id]=ratio;const h=this.messageHeights[message.id]||48;this.observeRead(message,visible&&ratio*h>=Math.min(24,h/2));})
  }
  @Builder private composer() {
    Column({space:8}) {
      if(this.mentionOpen) { Scroll(){Column(){this.action('@所有人','@everyone',()=>{this.mention();});ForEach(this.data.members.filter((member:Person)=>this.channel()?.members.includes(member.id)),(member:Person)=>{Row({space:10}){this.avatar(member,28);Text(member.name).fontColor(this.palette(5)).layoutWeight(1)}.padding(10).onClick(()=>{this.mention(member);})},(member:Person)=>member.id)}}.height(190).width('100%').backgroundColor(this.surface()).borderRadius(20) }
      if(this.emoji) { Scroll(){Flex({wrap:FlexWrap.Wrap}){ForEach(this.emojis,(emoji:string)=>{Text(emoji).fontSize(26).padding(10).width('16.6%').onClick(()=>{this.textChanged(this.text+emoji);this.caret=this.text.length;})})}}.height(180).backgroundColor(this.surface()).borderRadius(20) }
      ForEach(this.attachments,(file:Attachment)=>{Row(){Text(file.name).fontSize(13).layoutWeight(1).fontColor(this.palette(5));this.action('移除','Remove',()=>{this.attachments=this.attachments.filter((item:Attachment)=>item.id!==file.id);})}},(file:Attachment)=>file.id)
      if(this.pending) {
        Text(this.label('待确认发送结果，点击发送可重试同一条消息。','Pending confirmation. Send retries the same message.')).fontSize(11).fontColor('#D38A28')
        this.action('重新编辑','Edit again',()=>{
          this.getUIContext().showAlertDialog({title:this.label('放弃本次重试？','Discard this retry?'),message:this.label('网络失败时，上一条可能已送达。编辑后再发会成为一条新消息。','The previous message may already have arrived. Editing and sending creates a new message.'),
            primaryButton:{value:this.label('取消','Cancel'),action:()=>{}},secondaryButton:{value:this.label('重新编辑','Edit again'),action:()=>{this.act(async()=>{if(this.pending)await this.store.cache(this.scope(),'pending-'+this.pending.channelId,'');this.pending=undefined;});}}});
        })
      }
      Column() {
        TextArea({placeholder:this.channel()?.kind==='direct'?this.label('发送私信…','Send a message…'):this.label('发送消息，输入 @ 提醒成员…','Message, type @ to mention…'),text:this.text,controller:this.input}).fontColor(this.palette(5)).placeholderColor(this.listMuted()).fontSize(16).backgroundColor(Color.Transparent).maxLength(8000).constraintSize({minHeight:48,maxHeight:140}).enabled(!this.busy&&!this.pending).onChange((value:string)=>{this.textChanged(value);}).onTextSelectionChange((start:number,end:number)=>{this.caret=end;})
        Row({space:12}) {
          Button(){Image($r('app.media.emoji')).width(24).height(24)}.width(36).height(36).fontColor(this.accent()).backgroundColor(Color.Transparent).enabled(!this.pending).accessibilityText(this.label('表情','Emoji')).onClick(()=>{this.emoji=!this.emoji;this.mentionOpen=false;})
          Button(){Image($r('app.media.attach')).width(24).height(24)}.width(36).height(36).fontColor(this.accent()).backgroundColor(Color.Transparent).enabled(!this.busy&&!this.pending&&this.attachments.length<10).accessibilityText(this.label('上传文件','Attach file')).onClick(()=>{this.act(async()=>{if(this.blockedDirect())return;const channel=this.channelId;const file=await uploadFile(this.context(),this.api,channel);if(file&&this.channelId===channel)this.attachments=this.attachments.concat([file]);});})
          Blank()
          Button(){Image($r('app.media.send')).width(25).height(25)}.width(40).height(40).fontColor(Color.White).backgroundColor(this.accent()).enabled(!this.busy&&(!!this.text.trim()||!!this.attachments.length)).accessibilityText(this.label('发送','Send')).onClick(()=>{this.act(()=>this.send());})
        }.width('100%').padding({left:6,right:6,bottom:6})
      }.backgroundColor(this.surface()).borderRadius(24).border({width:1,color:this.dark()?'#40516B':'#FFFFFF'})
    }.padding({left:14,right:14,bottom:12}).width('100%')
  }
  private hasAgents():boolean{
    return this.channel()?.members.some((id:string)=>this.person(id).kind==='agent')||false;
  }
  private isWorkAgent(id:string):boolean{
    return !!this.channel()?.members.includes(id)&&this.person(id).kind==='agent'&&!this.channel()?.dissolved;
  }
  private closeDesk():void{
    this.deskControl.stop();
    this.desk='';
  }
  private hasDeskEntry():boolean{
    const chat=this.channel();
    return !!chat&&!chat.dissolved&&(chat.kind==='group'||(chat.kind==='direct'&&this.hasAgents()&&!this.blockedDirect()));
  }
  private deskReady():boolean{
    return this.ready&&this.active&&this.desk===this.channelId&&this.hasDeskEntry()&&
      (!this.detail||this.detail==='group'||this.detail==='work-sessions')&&!this.liveList&&
      !this.workEditor&&!this.viewedImage&&!!this.api.userId&&this.data.me.id===this.api.userId;
  }
  private previewDesk():void{
    if(this.desk||!this.hasDeskEntry()||!this.ready||!this.active||this.workEditor||this.liveList||this.viewedImage)return;
    if(!this.detail)this.input?.stopEditing();
    this.emoji=false;this.mentionOpen=false;
    this.desk=this.channelId;
    if(!this.deskReady())this.closeDesk();
  }
  private tapParticipant(member:Person):void{
    if(this.isWorkAgent(member.id)){this.openWorkSessions(member.id);return;}
    if(this.channel()?.dissolved)return;
    this.detail='';this.detailTrail=[];this.mentionStart=-1;this.mention(member);
  }
  private openWorkSessions(id:string=''):void{
    if(this.pending||this.busy||!this.hasAgents()||this.channel()?.dissolved)return;
    if(!this.detail)this.input?.stopEditing();
    const channel=this.channelId,scope=this.scope(),source=this.detail;
    this.emoji=false;this.mentionOpen=false;
    this.act(async()=>{
      await this.reloadTargets();
      if(!this.ready||!this.active||channel!==this.channelId||scope!==this.scope()||this.detail!==source)return;
      if(!this.targetReady)throw new Error(this.label('请联网并刷新电脑权限后再查看会话。','Reconnect and refresh computer access to view sessions.'));
      this.workAgent=id||this.effectiveTarget()?.agentId||'';
      this.profileTab='sessions';this.workEditor='';this.goDetail('work-sessions');
    });
  }
  private async continueWork(id:string,target:ComputerTarget|undefined,currentId:string):Promise<void>{
    const channel=this.channelId,owner=this.scope();
    if(this.pending||!this.isWorkAgent(id)||this.detail!=='work-sessions'||this.workEditor)return;
    const group=this.channel()?.kind==='group';
    if(group&&this.mentions.some((mention:Mention)=>mention.kind==='all'||mention.memberId!==id))
      throw new Error(this.label('草稿已提及其他成员，请返回聊天核对后再继续。','Check the other mentions in your draft before switching.'));
    const request:WorkScope={channelId:channel,agentId:id,workspaceId:target?.workspaceId||''};
    await this.reloadTargets();
    if(!this.ready||!this.active||channel!==this.channelId||owner!==this.scope()||this.detail!=='work-sessions')return;
    const checked=target?this.executionTargets.find((row:ComputerTarget)=>row.agentId===id&&
      row.workspaceId===target.workspaceId&&row.grantVersion===target.grantVersion):undefined;
    if(!this.targetReady||!this.approvalFresh||(target&&!checked?.online))
      throw new Error(this.label('电脑离线或项目授权已变化，请返回聊天重新选择。','Computer offline or access changed. Choose a project again in chat.'));
    const result=await this.api.json<WorkSessions>(workPath(request));
    if(!this.ready||!this.active||channel!==this.channelId||owner!==this.scope()||this.detail!=='work-sessions'||
      !this.isWorkAgent(id)||!!this.pending||!!this.workEditor)return;
    if(!validWorkState(result,group)||result.currentId!==currentId||result.sessions.some((item:WorkSession)=>item.id===currentId&&!!item.stale))
      throw new Error(this.label('当前工作会话已变化，请刷新后重试。','The active session changed. Refresh to try again.'));
    this.choosingDefault=false;this.applyTarget(!checked,checked);this.detail='';this.detailTrail=[];
    if(group&&!this.mentions.length){this.mentionStart=-1;this.mention(this.person(id));}
    try{this.getUIContext().getPromptAction().showToast({message:this.label('已切换至 ','Switched to ')+
      (result.sessions.find((item:WorkSession)=>item.id===currentId)?.title||this.person(id).name)});}catch{}
  }
  private openPendingApprovals(key:string=''):void{
    if(this.busy||!this.ready||this.detail==='computer-approvals')return;
    this.liveList=false;this.clearRequest();this.goDetail('computer-approvals');this.reviewKey=key;
  }
  private clearRequest():void{this.replyText='';this.requestView=undefined;}
  private async reloadTargets(background:boolean=false):Promise<void>{
    const current=this.channelId;const epoch=++this.targetEpoch;
    if(!current)return;
    this.nextApprovalCheck=Date.now()+15000;
    if(!background)this.targetLoading=true;
    try{
      const items=await this.api.json<TargetList>('/computer/targets?channelId='+current);
      if(this.channelId!==current||epoch!==this.targetEpoch)return;
      const before=this.effectiveTarget();
      this.executionTargets=items.targets;this.targetReady=true;this.approvalFresh=true;
      this.pickedTarget=this.textOnly?undefined:this.currentDefault();
      const replaced=!!before&&!items.targets.some((item:ComputerTarget)=>item.agentId===before.agentId&&
        item.workspaceId===before.workspaceId&&item.grantVersion===before.grantVersion);
      this.targetInvalid=!this.textOnly&&(replaced||(!!this.defaultTarget&&!this.pickedTarget)||
        (this.targetInvalid&&!this.defaultTarget));
    }catch(e){
      if(this.channelId===current && epoch===this.targetEpoch){
        this.approvalFresh=false;
        if(!background){
          this.targetReady=false;this.executionTargets=[];
          this.pickedTarget=undefined;
        }
        if((e as ApiFailure).status===401)this.report(e as Error);
      }
    }finally{
      if(this.channelId===current&&epoch===this.targetEpoch)this.targetLoading=false;
    }
  }
  private requiresProject():boolean {
    return this.channel()?.kind==='direct' && this.executionTargets.length>1;
  }
  private currentDefault():ComputerTarget|undefined {
    const key=this.defaultTarget;
    if(!key)return undefined;
    return this.executionTargets.find((row:ComputerTarget)=>row.agentId===key.agentId &&
      row.workspaceId===key.workspaceId && row.grantVersion===key.grantVersion);
  }
  private effectiveTarget():ComputerTarget|undefined {
    if(this.targetInvalid || this.textOnly || !this.targetReady)return undefined;
    if(this.pickedTarget)return this.pickedTarget;
    if(this.channel()?.kind==='direct' && this.executionTargets.length===1)return this.executionTargets[0];
    return undefined;
  }
  private openTargets():void {
    this.input?.stopEditing();
    this.targetHint='';this.choosingDefault=false;
    this.emoji=false;this.mentionOpen=false;this.targetMenu=true;
    this.reloadTargets();
  }
  private openChatApprovals():void {
    if(this.busy||this.pending||!this.hasAgents()||this.channel()?.dissolved)return;
    if(!this.detail)this.input?.stopEditing();
    this.emoji=false;this.mentionOpen=false;
    this.goDetail('chat-approvals');
    this.reloadTargets();
  }
  private async saveHandoff(change:HandoffChange):Promise<void>{
    if(!this.active||this.detail!=='chat-approvals'||this.pending||this.channelId!==change.channelId||
      this.channel()?.kind!=='group'||this.channel()?.dissolved)return;
    const owner=this.scope();
    const changed=this.label('协作权限已变化，请核对最新设置后重试。','Collaboration access changed. Check the refreshed settings.');
    if(!this.approvalFresh||this.targetLoading||!this.executionTargets.some((row:ComputerTarget)=>matchHandoff(row,change))){
      await this.reloadTargets();
      if(this.channelId===change.channelId&&this.scope()===owner)throw new Error(changed);
      return;
    }
    this.targetEpoch++;
    try{
      const saved=await this.api.json<ComputerTarget>('/computer/targets/handoff','POST',change);
      if(this.channelId!==change.channelId||owner!==this.scope())return;
      const updated=saved.handoffs?.find((edge:AgentHandoff)=>edge.fromAgentId===change.fromAgentId&&edge.fromGrantVersion===change.fromGrantVersion);
      if(saved.agentId!==change.agentId||saved.workspaceId!==change.workspaceId||saved.grantVersion!==change.grantVersion||
        !updated||updated.version<=change.version||updated.enabled!==change.enabled||updated.autoApprove!==change.autoApprove)
        throw new Error(changed);
      this.executionTargets=this.executionTargets.map((row:ComputerTarget)=>matchHandoff(row,change)?saved:row);
      if(this.pickedTarget&&matchHandoff(this.pickedTarget,change))this.pickedTarget=saved;
      this.nextApprovalCheck=Date.now()+15000;
      if(this.active&&this.detail==='chat-approvals')this.getUIContext().getPromptAction().showToast({
        message:change.enabled?this.label('已更新转交设置','Handoff settings saved'):this.label('已关闭转交','Handoffs disabled')});
    }catch(e){
      if(this.channelId!==change.channelId||owner!==this.scope())return;
      if((e as ApiFailure).status===401)throw e as Error;
      await this.reloadTargets();
      if(this.channelId===change.channelId&&owner===this.scope())throw new Error(changed);
    }
  }
  private async saveChatApproval(change:ChatApprovalChange):Promise<void> {
    if(!this.active||this.detail!=='chat-approvals'||this.pending||this.channelId!==change.channelId||
      !this.hasAgents()||this.channel()?.dissolved)return;
    const scope=this.scope();
    const changed=this.label('授权或审批方式已变化，已重新核对，请确认后再设置。',
      'Access or approval settings changed. Check the refreshed details and try again.');
    if(!this.approvalFresh||this.targetLoading||!this.executionTargets.some((row:ComputerTarget)=>matchesChatApproval(row,change))){
      await this.reloadTargets();
      if(this.channelId===change.channelId&&this.scope()===scope)throw new Error(changed);
      return;
    }
    // Supersede any read started before the owner confirmed this exact revision.
    this.targetEpoch++;
    try{
      const result=await this.api.json<ComputerTarget>('/computer/targets/auto-approve','POST',change);
      if(this.channelId!==change.channelId||this.scope()!==scope)return;
      if(result.workspaceId!==change.workspaceId||result.agentId!==change.agentId||result.grantVersion!==change.grantVersion||
        result.isOwner!==true||result.autoApprove!==change.enabled||!Number.isSafeInteger(result.approvalVersion)||
        (result.approvalVersion??0)<=change.approvalVersion){
        throw new Error(this.label('暂时无法确认保存结果，请刷新核对。','Refresh to verify the saved approval setting.'));
      }
      this.executionTargets=this.executionTargets.map((row:ComputerTarget)=>matchesChatApproval(row,change)?result:row);
      if(this.pickedTarget&&matchesChatApproval(this.pickedTarget,change))this.pickedTarget=result;
      this.approvalFresh=true;
      this.nextApprovalCheck=Date.now()+15000;
      // Changing one approver can invalidate incoming and outgoing handoffs.
      if(this.channel()?.kind==='group')await this.reloadTargets();
      if(this.channelId!==change.channelId||this.scope()!==scope)return;
      const confirmed=this.approvalReady()&&this.executionTargets.some((row:ComputerTarget)=>
        row.agentId===change.agentId&&row.workspaceId===change.workspaceId&&row.grantVersion===change.grantVersion&&
        row.isOwner===true&&row.autoApprove===change.enabled);
      if(this.active&&this.detail==='chat-approvals')this.getUIContext().getPromptAction().showToast({
        message:!confirmed?this.label('请刷新核对当前审批方式。','Refresh to check the current approval setting.'):
          this.approvalScope()+' · '+result.agentName+' · '+(change.enabled?
            this.label('已开启本人任务自动审批','Auto-approval on for my tasks'):
            this.label('已恢复每次询问','Ask each time restored'))
      });
    }catch(e){
      if(this.channelId!==change.channelId||this.scope()!==scope)return;
      const status=(e as ApiFailure).status;
      if(status===401)throw e as Error;
      await this.reloadTargets();
      if(this.channelId!==change.channelId||this.scope()!==scope)return;
      if(status===409||status===403||status===404)throw new Error(changed);
      throw new Error(this.label('未能确认保存结果，请核对最新状态。','Could not confirm the change. Review the latest status.'));
    }
  }
  private chooseTarget(chatOnly:boolean, target?:ComputerTarget):void {
    if(this.targetLoading||!this.targetReady||this.pending||this.busy)return;
    this.applyTarget(chatOnly,target);
  }
  private applyTarget(chatOnly:boolean,target?:ComputerTarget):void{
    const direct=this.channel()?.kind==='direct';
    const remembered=direct?this.currentDefault():undefined;
    if(!chatOnly&&!target&&!remembered&&(this.requiresProject()||(direct&&!!this.defaultTarget))){
      this.choosingDefault=true;
      this.targetHint=this.defaultTarget?this.label('原授权已变化，请重新选择电脑和文件夹。','Access changed. Choose a default again.'):
        this.label('请选择默认电脑和文件夹，仅在本机的这条私信中记住。','Choose a default for this chat on this phone.');
      return;
    }
    if(target && !target.online){
      this.targetHint=this.label('电脑离线，请上线后刷新或选择其他项目。','This computer is offline. Refresh when online or select another project.');
      return;
    }
    const chosen=chatOnly?undefined:target||remembered;
    if(chosen)this.defaultTarget={agentId:chosen.agentId,workspaceId:chosen.workspaceId,grantVersion:chosen.grantVersion};
    else if(!direct)this.defaultTarget=undefined;
    this.automatic=!chatOnly&&(!target||this.choosingDefault);
    this.targetInvalid=false;this.textOnly=chatOnly;this.pickedTarget=chosen;
    if(direct){
      const preference:ExecutionPreference={mode:chatOnly?'chat':this.automatic?'auto':'project',target:this.defaultTarget};
      this.store.cache(this.scope(),'execution-'+this.channelId,JSON.stringify(preference)).catch(()=>{
        this.error=this.label('已切换，本机未能保存默认项目。','Switched for now. Could not save the default on this phone.');
      });
    }
    this.targetMenu=false;this.error='';this.scrollLatest=this.chatAtBottom;
  }
  private projectLabel(row:ComputerTarget):string {
    const title=row.channelId===this.channelId&&this.channel()?.kind==='direct'
      ? this.label('本次私信','This private chat') : row.projectName;
    const duplicate=this.executionTargets.some((other:ComputerTarget)=>
      other.agentId===row.agentId && other.workspaceId!==row.workspaceId &&
      other.projectName===row.projectName && other.workspaceName===row.workspaceName && other.deviceName===row.deviceName);
    return title+(duplicate?' · #'+row.workspaceId.slice(-6):'');
  }
  private targetReceipt(row:ComputerTarget):string {
    return row.agentName+' · '+row.deviceName+' · '+this.projectLabel(row)+' / '+row.workspaceName;
  }
  private isSelectedTarget(row:ComputerTarget):boolean {
    return !this.targetInvalid && !this.textOnly && !this.automatic && this.pickedTarget?.workspaceId===row.workspaceId &&
      this.pickedTarget?.agentId===row.agentId && this.pickedTarget?.grantVersion===row.grantVersion;
  }
  private previewTarget():ComputerTarget|undefined {
    if(this.targetInvalid||this.textOnly||!this.targetReady)return undefined;
    const chat=this.channel();
    if(!chat||chat.dissolved)return undefined;
    if(chat.kind==='direct')return this.effectiveTarget();
    return groupPreviewTarget(this.executionTargets,chat.members.filter((id:string)=>this.isWorkAgent(id)),this.mentions,this.pickedTarget);
  }
  private targetTitle():string {
    if(this.targetInvalid)return this.label('授权已变化，请重新选择','Access changed. Select again');
    if(this.textOnly)return this.label('仅讨论','Chat only');
    if(!this.targetReady)return this.targetLoading?this.label('正在核对执行电脑…','Checking computers…'):this.label('暂时无法核对电脑','Unable to check computers');
    const row=this.previewTarget();
    if(row)return (row.online?'':this.label('离线 · ','Offline · '))+row.deviceName+
      (this.channel()?.kind==='group'?' · '+row.agentName:'');
    if(this.pickedTarget)return this.label('请核对指定的智能体','Check selected agent');
    if(!this.executionTargets.length)return this.label('暂无电脑授权','No computer access');
    if(this.requiresProject())return this.label('选择电脑和文件夹','Choose computer and folder');
    return this.label('自动匹配','Automatic');
  }
  private targetSubtitle():string {
    if(this.textOnly)return this.label('只回复消息，不操作电脑','Replies only. No computer actions.');
    if(this.targetInvalid||!this.targetReady)return this.label('查看电脑和授权范围','Review computers and access');
    const row=this.previewTarget();
    if(row)return (this.automatic?this.label('自动匹配 · ','Automatic · '):this.label('指定 · ','Selected · '))+
      this.projectLabel(row)+' / '+row.workspaceName;
    if(this.pickedTarget)return this.label('请只 @ 所选智能体，或重新选择电脑','Mention only the selected agent or change computer');
    if(!this.executionTargets.length)return this.label('可继续聊天，操作电脑需先授权','Chat available. Allow access for computer tasks.');
    if(this.requiresProject())return this.label('选择电脑，或切换到仅讨论','Choose a computer or chat only');
    return this.label('按 @ 分工，也可指定电脑和项目','Use @ or choose a computer and project');
  }
  private approvalReady():boolean {
    return this.targetReady&&!this.targetLoading&&this.approvalFresh&&this.online;
  }
  private approvalScope():string {
    return this.channel()?.kind==='group'?this.label('本群','Group'):this.label('本次私信','This chat');
  }
  private approvalLabel():string {
    return activeApprovalLabel(this.previewTarget(),this.approvalReady(),this.textOnly,this.language);
  }
  private hasAutoApproval():boolean {
    const row=this.previewTarget();
    return this.approvalReady()&&!!row&&row.online&&automaticInChat(row);
  }
  private approvalColor():string {
    return this.hasAutoApproval()?(this.dark()?'#92EFCC':'#116651'):this.listAction();
  }
  @Builder private executionBar(){
    Row({space:6}){
      Row({space:8}){
        SymbolGlyph(this.textOnly?$r('sys.symbol.message'):$r('sys.symbol.desktop')).fontSize(18).fontColor([this.listAction()])
        Column({space:2}){
          Text(this.targetTitle()).fontColor(this.targetInvalid?(this.dark()?'#FFB87A':'#955010'):this.foreground())
            .fontWeight(FontWeight.Medium).fontSize(14).width('100%').maxLines(2).textOverflow({overflow:TextOverflow.Ellipsis})
          Text(this.targetSubtitle()).fontColor(this.listMuted()).fontSize(12).width('100%').maxLines(2).textOverflow({overflow:TextOverflow.Ellipsis})
        }.layoutWeight(1).alignItems(HorizontalAlign.Start)
        SymbolGlyph($r('sys.symbol.chevron_down')).fontSize(12).fontColor([this.listAction()])
      }.layoutWeight(1).constraintSize({minHeight:44}).accessibilityGroup(true).focusable(true)
        .accessibilityText(this.label('选择执行方式，','Choose execution mode, ')+this.targetTitle()+' · '+this.targetSubtitle())
        .onClick(()=>{this.openTargets();})
      Button({type:ButtonType.Normal}){
        Column({space:2}){
          Text(this.approvalScope()).fontSize(11).fontColor(this.approvalColor())
          Text(this.approvalLabel()).fontSize(12).fontWeight(FontWeight.Medium).fontColor(this.approvalColor()).textAlign(TextAlign.Center)
        }.padding({left:9,right:9,top:5,bottom:5})
      }.constraintSize({minHeight:44,maxWidth:'42%'}).borderRadius(12)
        .backgroundColor(this.hasAutoApproval()?(this.dark()?'#153C37':'#E6F7F1'):(this.dark()?'#2A4261':'#EAF3FF'))
        .accessibilityText(this.approvalScope()+this.label('自动审批设置，',' approval settings, ')+this.approvalLabel())
        .onClick(()=>{this.openChatApprovals();})
    }.width('94%').padding({left:12,right:6,top:5,bottom:5})
      .backgroundColor(this.surface()).borderRadius(16).margin({bottom:5}).enabled(!this.pending&&!this.busy)
  }
  @Builder private targetMark(selected:boolean){
    if(selected){
      SymbolGlyph($r('sys.symbol.checkmark_circle')).fontSize(22).fontColor([this.listAction()])
        .accessibilityText(this.label('已选中','Selected'))
    }else{
      Text('').width(19).height(19).border({width:1.4,color:this.dark()?'#7389A8':'#ACBAD1',radius:10})
    }
  }
  private autoDescription():string {
    if(this.channel()?.kind==='direct'){
      const remembered=this.currentDefault();
      if(remembered)return this.label('默认 · ','Default · ')+remembered.deviceName+' / '+remembered.workspaceName+
        (remembered.online?'':this.label('（电脑离线）',' (offline)'));
      if(this.defaultTarget)return this.label('原授权已变化，请重新选择。','Access changed. Choose again.');
    }
    if(this.requiresProject())return this.label('选择默认电脑和文件夹，在本机记住。','Choose a default on this device.');
    if(!this.executionTargets.length)return this.label('当前只能聊天，授权后可自动匹配。','Chat is available. Grant access to enable automatic selection.');
    if(this.channel()?.kind==='direct')return this.label('使用唯一授权的项目，离线时不切换电脑。','Use the only authorized project. Stay on the same computer if offline.');
    return this.label('按 @ 指定智能体，多位智能体未被点名时只讨论。','Use @ to assign work. Groups with multiple agents default to discussion.');
  }
  @Builder private modeChoice(chatOnly:boolean,selected:boolean){
    Row({space:12}){
      SymbolGlyph(chatOnly?$r('sys.symbol.message'):$r('sys.symbol.wand_and_stars')).fontSize(20).fontColor([this.listAction()])
      Column({space:4}){
        Text(chatOnly?this.label('仅讨论','Chat only'):this.label('自动匹配','Automatic'))
          .fontSize(16).fontWeight(FontWeight.Medium).fontColor(this.palette(5)).width('100%')
        Text(chatOnly?this.label('智能体只回复消息，不操作电脑。','The agent replies without operating a computer.'):this.autoDescription())
          .fontSize(13).fontColor(this.listMuted()).width('100%')
      }.layoutWeight(1).alignItems(HorizontalAlign.Start)
      this.targetMark(selected)
    }.width('100%').padding(14).backgroundColor(this.surface()).borderRadius(16)
      .border({width:1.5,color:selected?this.listAction():Color.Transparent,radius:16})
      .enabled(!this.busy&&!this.targetLoading&&this.targetReady)
      .accessibilityGroup(true).focusable(true).onClick(()=>{this.chooseTarget(chatOnly);})
  }
  private targetRights(row:ComputerTarget):string {
    const result:string[]=[];
    if(row.rights.read)result.push(this.label('读取','Read'));
    if(row.rights.write)result.push(this.label('编辑','Edit'));
    if(row.rights.execute)result.push(this.label('命令','Commands'));
    result.push(row.rights.mcp?this.label('浏览器与软件','Browser & apps'):this.label('未开启软件权限','App access off'));
    if(row.online&&(row.rights.mcp||row.rights.execute))result.push(
      activeApprovalLabel(row,this.approvalReady(),false,this.language));
    return result.join(' · ');
  }
  @Builder private projectChoice(row:ComputerTarget){
    Row({space:12}){
      Column({space:5}){
        Row({space:6}){
          Text(row.deviceName+' · '+row.agentName).layoutWeight(1).fontWeight(FontWeight.Medium).fontSize(16).fontColor(this.palette(5)).wordBreak(WordBreak.BREAK_ALL)
          Text(row.online?this.label('在线','Online'):this.label('离线','Offline')).fontSize(12)
            .fontColor(row.online?(this.dark()?'#82DBBF':'#12664A'):this.listMuted())
        }.width('100%')
        Row({space:6}){
          SymbolGlyph($r('sys.symbol.folder')).fontSize(15).fontColor([this.listMuted()])
          Text(this.projectLabel(row)+' / '+row.workspaceName).fontSize(14).fontColor(this.listMuted()).layoutWeight(1).wordBreak(WordBreak.BREAK_ALL)
        }.width('100%')
        Text(this.targetRights(row)).fontSize(12).fontColor(this.listMuted()).width('100%')
      }.layoutWeight(1).alignItems(HorizontalAlign.Start)
      this.targetMark(this.isSelectedTarget(row))
    }.width('100%').padding(14).backgroundColor(this.surface()).borderRadius(16)
      .border({width:1.5,color:this.isSelectedTarget(row)?this.listAction():Color.Transparent,radius:16})
      .enabled(!this.targetLoading&&!this.busy).focusable(true).accessibilityGroup(true)
      .onClick(()=>{this.chooseTarget(false,row);})
  }
  @Builder private targetSelector(){
    Column(){
      Row({space:8}){
        Button(){SymbolGlyph($r('sys.symbol.chevron_left')).fontSize(21).fontColor([this.listAction()])}
          .width(44).height(44).backgroundColor(Color.Transparent).accessibilityText(this.label('返回会话','Back to chat'))
          .onClick(()=>{this.targetMenu=false;this.scrollLatest=this.chatAtBottom;})
        Text(this.label('执行方式','Execution mode')).fontSize(21).fontWeight(FontWeight.Bold).fontColor(this.palette(5)).layoutWeight(1)
        Button(this.label('刷新','Refresh')).fontColor(this.listAction()).backgroundColor(Color.Transparent)
          .fontSize(15).height(44).enabled(!this.targetLoading&&!this.busy).onClick(()=>{this.reloadTargets();})
      }.width('100%').padding({top:8,bottom:8,left:6,right:8})
      Scroll(){
        Column({space:10}){
          if(this.targetLoading){
            Text(this.label('正在核对电脑和项目…','Checking computers and projects…')).fontColor(this.listMuted()).fontSize(14).width('100%')
          }else if(!this.targetReady){
            Text(this.label('未能获取授权范围，请检查网络和服务器版本后刷新。','Check your connection and server version, then refresh.')).fontColor(this.listMuted()).width('100%')
          }else{
            this.modeChoice(false,this.choosingDefault||(this.automatic&&!this.textOnly&&!this.targetInvalid&&(!this.requiresProject()||!!this.pickedTarget)))
            this.modeChoice(true,this.textOnly&&!this.choosingDefault)
            if(this.targetHint){
              Text(this.targetHint).fontSize(14).fontColor(this.listAction()).width('100%').padding({left:5,right:5})
            }
            Text(this.choosingDefault?this.label('选择默认目标','Choose default target'):this.label('指定电脑和文件夹','Choose a computer and folder')).fontSize(15).fontWeight(FontWeight.Medium)
              .fontColor(this.listMuted()).width('100%').padding({top:10,left:4})
            if(!this.executionTargets.length){
              Text(this.label('在电脑上打开千机，进入此会话，添加项目文件夹并为智能体授权。完成后在这里点刷新。','Open this chat on the desktop, add a folder and approve the agent’s access. Then refresh.'))
                .fontSize(14).fontColor(this.listMuted()).width('100%').padding(16).backgroundColor(this.surface()).borderRadius(16)
            }
            ForEach(this.executionTargets,(row:ComputerTarget)=>{
              this.projectChoice(row)
            },(row:ComputerTarget)=>JSON.stringify(row)+'|'+this.approvalReady().toString()+'|'+this.isSelectedTarget(row).toString())
          }
        }.width('100%').padding({left:16,right:16,bottom:24})
      }.width('100%').align(Alignment.TopStart).layoutWeight(1)
    }.width('100%').layoutWeight(1).backgroundColor(this.pageBackground())
  }
  private requestLabel(kind:string):string{
    if(kind==='qr')return this.label('扫码验证','Scan to verify');
    if(kind==='phone')return this.label('填写手机号','Enter phone number');
    if(kind==='code')return this.label('填写验证码','Enter verification code');
    if(kind==='file')return this.label('核对文件回传','Review file delivery');
    return this.label('查看并处理','Review request');
  }
  private async showRequest(item:LiveRequest):Promise<void>{
    this.clearRequest();
    if(['qr','phone','code'].includes(item.kind)&&!this.api.origin.startsWith('https://'))throw new Error(this.label('为保护账号，请使用 HTTPS 连接后再验证','Private requests require HTTPS.'));
    const detail=await this.api.json<LiveRequest>('/computer/interactions/'+item.id);
    if(this.ready&&this.active&&this.liveList&&item.id===detail.id&&this.data.interactions?.some((r:LiveRequest)=>r.id===detail.id))this.requestView=detail;
  }
  private async answerRequest(item:LiveRequest,decision:string):Promise<void>{
    if(!this.ready||!this.active||!this.liveList||this.requestView?.id!==item.id||
      !this.data.interactions?.some((r:LiveRequest)=>r.id===item.id))return;
    const reply:LiveReply={decision};
    if(decision==='submit' && ['phone','code','question'].includes(item.kind)){
      if(item.kind!=='question'&&!this.api.origin.startsWith('https://'))throw new Error(this.label('请通过 HTTPS 处理或在原电脑完成','Use HTTPS or complete on the computer.'));
      if(!validPrivateInput(item.kind,this.replyText))return;
      reply.value=this.replyText.trim();
    }
    this.replyText='';
    try{await this.api.json<Ok>('/computer/interactions/'+item.id+'/answer','POST',reply);}
    catch(err){
      if([404,409,410].includes((err as ApiFailure).status)){
        this.clearRequest();await this.loadState();
        throw new Error(this.label('请求已处理或已失效，请核对最新任务状态。','This request closed or expired. Check the task status.'));
      }
      throw err as Error;
    }
    this.clearRequest();this.liveList=false;await this.loadState();
  }
  @Builder private handleRequest(item:LiveRequest){
    Text(item.agentName+' · '+item.deviceName+' / '+item.workspaceName).fontSize(14).fontColor(this.listMuted()).width('100%')
    Text(this.label('发起人 ','From ')+(item.requesterName||'—')+' · '+this.label('电脑所有人 ','Owner ')+(item.ownerName||'—')).fontSize(13).fontColor(this.listMuted()).width('100%')
    Text(item.prompt).fontSize(19).fontWeight(FontWeight.Bold).fontColor(this.palette(5)).width('100%')
    Text(this.label('请在 ','Respond by ')+new Date(item.expires).toLocaleTimeString()+this.label(' 前处理','')).fontSize(13).fontColor(this.listMuted()).width('100%')
    if(item.target){Text(item.target).fontSize(16).fontColor(this.accent()).width('100%')}
    if(item.kind==='qr'&&item.image){
      Image(item.image).width(238).height(238).objectFit(ImageFit.Contain).backgroundColor('#FFFFFF').padding(10).borderRadius(12)
      Text(this.label('核对网站后用另一台设备扫码，也可在电脑上完成扫码。验证成功后再点下方按钮。','Check the site. Scan with another device or complete verification on the computer before continuing.')).fontSize(13).fontColor(this.listMuted())
    }
    if(item.kind==='phone'||item.kind==='code'){
      Text(this.label('请核对上方网站，仅处理本人发起的登录。内容单次填入原网页，不发送给智能体或群聊。','Check the original site. This value goes only to its form, not the chat.')).fontSize(14).fontColor(this.palette(5))
      TextInput({text:this.replyText,placeholder:item.kind==='phone'?this.label('手机号码','Phone number'):this.label('数字验证码','Verification code')}).type(item.kind==='phone'?InputType.PhoneNumber:InputType.NUMBER_PASSWORD).maxLength(item.kind==='phone'?17:10).enableAutoFill(false).copyOption(CopyOptions.None).onChange((v:string)=>{this.replyText=v;})
      Text(item.kind==='phone'?this.label('请输入 6–16 位数字，可带开头的 + 号。','Enter 6–16 digits, optionally starting with +.'):
        this.label('请输入 4–10 位数字。','Enter 4–10 digits.')).fontSize(13).fontColor(this.listMuted()).width('100%')
      Button(this.label('我已在原电脑完成','I completed this on the computer')).enabled(!this.busy).onClick(()=>{this.act(()=>this.answerRequest(item,'manual'));})
    }else if(item.kind==='question'){
      Text(this.label('回复将交给该智能体，请勿输入密码或验证码。','Shared with the agent. Never enter secrets.')).fontColor(this.listMuted()).fontSize(14)
      TextArea({text:this.replyText,placeholder:this.label('补充任务信息','Your answer')}).maxLength(1000).height(100).onChange((v:string)=>{this.replyText=v;})
    }
    Button(item.kind==='file'?this.label('批准发送附件','Allow file delivery'):item.kind==='qr'?
      this.label('已完成扫码，继续任务','Scan complete, continue'):this.label('确认并继续原任务','Confirm and continue'))
      .width('100%').height(46).backgroundColor(this.accent()).enabled(!this.busy&&validPrivateInput(item.kind,this.replyText))
      .onClick(()=>{this.act(()=>this.answerRequest(item,'submit'));})
    Button(this.label('拒绝并停止','Decline and stop')).fontColor('#CF4356').backgroundColor(Color.Transparent).enabled(!this.busy).onClick(()=>{this.act(()=>this.answerRequest(item,'cancel'));})
  }
  @Builder private liveRequests(){
    Scroll(){
      Column({space:16}){
        Row(){
          Button(this.label('返回','Back')).fontColor(this.accent()).backgroundColor(Color.Transparent).onClick(()=>{if(this.requestView)this.clearRequest();else this.liveList=false;})
          Text(this.label('等待你处理','Needs your input')).fontColor(this.palette(5)).fontWeight(FontWeight.Bold).fontSize(22).layoutWeight(1)
        }.width('100%')
        if(this.requestView){this.handleRequest(this.requestView!)}
        else{
          ForEach(this.data.interactions||[],(req:LiveRequest)=>{
            Column({space:8}){
              Text(req.agentName+' · '+req.deviceName+' · '+req.workspaceName).fontSize(14).fontColor(this.accent()).width('100%')
              Text(req.prompt).fontColor(this.palette(5)).fontSize(16).width('100%')
              Text(this.requestLabel(req.kind)).fontColor(this.accent()).fontSize(14).width('100%')
            }.width('100%').padding(16).backgroundColor(this.surface()).borderRadius(16).onClick(()=>{this.act(()=>this.showRequest(req));})
          },(req:LiveRequest)=>req.id)
        }
      }.padding(18).width('100%')
    }.align(Alignment.TopStart).width('100%').layoutWeight(1)
  }
  @Builder private chatView() {
    Column() {
      Row({space:10}) {
        if(this.viewportWidth<800){
          Button(){SymbolGlyph($r('sys.symbol.chevron_left')).fontSize(21).fontColor([this.listAction()])}
            .width(44).height(44).backgroundColor(Color.Transparent).accessibilityText(this.label('返回消息','Back to messages')).onClick(()=>{this.channelId='';})
        }
        if(this.channel()){
          // A reused chat view can switch directly from a group to an agent DM.
          // Recreate the portrait when the conversation or identity changes.
          ForEach([this.channelPerson(this.channel()!)],(member:Person)=>{
            if(this.hasAgents()&&!this.channel()?.dissolved&&!this.pending){
              Stack(){this.avatar(member,38)}.width(44).height(44).focusable(true).accessibilityGroup(true)
                .accessibilityText(this.label('查看智能体工作会话','Open agent work sessions')).onClick(()=>{this.openWorkSessions();})
            }else{this.avatar(member,38)}
          },(member:Person)=>this.channelId+'|'+member.id+'|'+member.name+'|'+(member.kind||'')+'|'+(member.provider||''))
        }
        Column({space:3}){
          Text(this.channel()?this.channelName(this.channel()!):'').fontSize(18).fontWeight(FontWeight.Bold).fontColor(this.palette(5)).maxLines(1).textOverflow({overflow:TextOverflow.Ellipsis})
          Text(this.viewportWidth>=(this.language==='en'?440:380)&&this.hasAgents()&&!this.channel()?.dissolved&&!this.pending?
            (this.channel()?.kind==='group'?(this.channel()?.members.length||0).toString()+this.label(' 人 · ',' members · '):this.label('私信 · ','Chat · '))+
              this.label('点头像看会话','Tap for chats'):
            this.channel()?.kind==='direct'?this.label('私信','Chat'):(this.channel()?.members.length||0).toString()+this.label(' 位成员',' members'))
            .fontSize(12).fontColor(this.listMuted()).maxLines(1).textOverflow({overflow:TextOverflow.Ellipsis})
        }.layoutWeight(1).alignItems(HorizontalAlign.Start)
        if(this.hasDeskEntry()){
          Button(){SymbolGlyph($r('sys.symbol.desktop')).fontSize(22).fontColor([this.listAction()])}
            .width(44).height(44).backgroundColor(Color.Transparent)
            .accessibilityText(this.label('查看桌面','View desktop')).onClick(()=>{this.previewDesk();})
        }
        Button(){SymbolGlyph($r('sys.symbol.ellipsis_circle')).fontSize(24).fontColor([this.listAction()])}
          .width(44).height(44).backgroundColor(Color.Transparent).accessibilityText(this.label('会话设置','Conversation settings'))
          .onClick(()=>{this.goDetail('group');this.destructiveConfirm='';})
      }.padding(16).height(76).width('100%')
      if(this.hasAgents()&&!this.channel()?.dissolved){this.executionBar()}
      Scroll(this.scroller){Column(){this.action('加载更早消息','Load earlier messages',()=>{this.act(()=>this.loadMessages(true));});ForEach(this.messages,(message:Message)=>{this.messageRow(message)},(message:Message)=>this.scope()+':'+message.channel_id+':'+message.id+JSON.stringify(message.attachments)+JSON.stringify(message.reads)+JSON.stringify(message.deliveries));if(!this.messages.length){Text(this.label('一起，把想法变成作品','Turn ideas into something real, together.')).fontSize(18).fontColor(this.listMuted()).padding(40)}}.width('100%').padding({left:16,right:16}).onAreaChange(()=>{if(this.scrollLatest){this.scroller.scrollEdge(Edge.Bottom);this.scrollLatest=false;}})}.onScrollStop(()=>{this.chatAtBottom=this.scroller.isAtEnd();}).align(Alignment.TopStart).layoutWeight(1).width('100%')
      if(this.channel()?.dissolved){
        Text(this.label('此群已解散，消息仅供查看','This group was dissolved. Messages are read-only.')).fontColor(this.listMuted()).padding(20)
      }else if(this.blockedDirect()){
        Row({space:10}){
          Text(this.label('重新添加好友后即可继续私信','Add this friend again to continue messaging.')).fontColor(this.listMuted()).fontSize(14).layoutWeight(1)
          Button(this.label('添加好友','Add friend')).fontSize(14).height(44).backgroundColor(this.surface()).fontColor(this.listAction()).onClick(()=>{this.goDetail('friends-add');})
        }.width('100%').padding(16)
      }else{this.composer()}
    }.width('100%').layoutWeight(1)
  }
  private openNotificationSettings(): void {
    this.notificationFeedback = '';
    this.goDetail('phone-notifications');
    this.refreshNotifications();
  }
  private notificationSummary(): string {
    switch (this.notificationStatus) {
      case 'ready': return this.label('已连接系统推送','Push notifications connected');
      case 'denied': return this.label('请在系统设置中允许通知','Allow notifications in system settings');
      case 'local': return this.label('仅本机提醒，远程推送未配置','Local alerts only. Remote push is not configured.');
      case 'service': return this.label('暂时无法连接手机推送服务','Phone push service unavailable');
      case 'retry': return this.label('暂时无法确认推送状态','Could not verify push status');
      case 'removing': return this.label('正等待同步关闭设置，仍可能收到推送','Waiting to sync. You may still receive push notifications.');
      default: return this.label('未开启','Off');
    }
  }
  private async changeNotifications(action: string): Promise<void> {
    if (this.notificationBusy || !this.ready) return;
    const scope = this.scope();
    this.notificationFeedback = '';
    this.notificationBusy = true;
    try {
      if (action === 'settings') {
        const opened = await openPhoneSettings(this.context());
        if (!opened && scope === this.scope()) this.notificationFeedback = this.label('请在手机设置中找到千机，允许接收通知。','Allow notifications for Qianji in phone settings.');
      } else if (action === 'test') {
        const sent = await this.phoneNotifications.test(this.language === 'en');
        if (scope === this.scope()) this.notificationFeedback = sent ?
          this.label('已发送本机测试，请查看通知栏。此测试不验证远程推送。','Check the notification panel. This local test does not check remote delivery.') :
          this.label('未能发送测试通知，请检查系统设置。','Could not post a test notification. Check system settings.');
      } else if (action === 'sync') {
        await this.phoneNotifications.sync();
      } else {
        await this.phoneNotifications.toggle(this.context(), action === 'enable');
      }
    } finally { this.notificationBusy = false; }
  }
  @Builder private phoneNotificationView() {
    Column({space:12}) {
      Row({space:12}) {
        Text(this.label('接收系统通知','Receive system notifications')).layoutWeight(1).fontSize(17).fontColor(this.palette(5))
        Toggle({type:ToggleType.Switch,isOn:['ready','local','service','retry'].includes(this.notificationStatus)})
          .selectedColor(this.accent()).enabled(!this.notificationBusy && this.notificationScope === this.scope())
          .accessibilityText(this.label('接收系统通知','Receive system notifications'))
          .onChange((on:boolean)=>{this.changeNotifications(on?'enable':'disable');})
      }.width('100%')
      Text(this.notificationSummary()).fontSize(15).fontColor(this.listAction()).width('100%')
      if (this.notificationStatus === 'off') {
        Text(this.label('开启后，千机会将本机推送标识发送至当前服务，用来提醒你查看新消息和待处理事项。通知中不显示消息正文。','If enabled, your push identifier is shared with the current service to alert you to messages and requests. Message text stays private.')).fontSize(14).lineHeight(21).fontColor(this.listMuted()).width('100%')
      } else if (this.notificationStatus === 'denied') {
        this.action('前往系统设置','Open system settings',()=>{this.changeNotifications('settings');})
      } else if (this.notificationStatus !== 'ready' && this.notificationStatus !== 'removing') {
        Text(this.label('仅在系统允许千机继续运行时提醒。应用被暂停或关闭后，无法靠本机提醒接收新消息。','Local alerts work only while the system allows the app to run. They stop when it is suspended or closed.')).fontSize(14).lineHeight(21).fontColor(this.listMuted()).width('100%')
      }
      if (['ready','local','service','retry'].includes(this.notificationStatus)) {
        Button(this.label('发送本机测试通知','Send a local test notification')).width('100%').height(46).backgroundColor(this.accent())
          .enabled(!this.notificationBusy).onClick(()=>{this.changeNotifications('test');})
      }
      if (['local','service','retry','removing'].includes(this.notificationStatus)) {
        this.action('重新检查','Check again',()=>{this.changeNotifications('sync');})
      }
      if (this.notificationFeedback) { Text(this.notificationFeedback).fontSize(14).lineHeight(21).fontColor(this.listMuted()).width('100%') }
    }.width('100%').alignItems(HorizontalAlign.Start).padding(18).backgroundColor(this.surface()).borderRadius(18)
  }
  @Builder private notices() {
    NativeNotificationHistory({
      offerSystemAlerts:this.notificationStatus==='off'||this.notificationStatus==='denied',
      onPhoneSettings:()=>{this.openNotificationSettings();},
      showDetail:$noticeDetail,pendingCount:this.data.me.computerPending||0,
      onChanged:()=>{this.loadState().catch((error:Error)=>{if(this.active)this.report(error);});},
      onSettings:(id:string)=>{this.noticeDetail=false;this.goDetail(id);},
      onReview:(key:string)=>{this.noticeDetail=false;this.goDetail('computer-approvals');this.reviewKey=key;},
      api:this.api,language:this.language,foreground:this.foreground(),surface:this.surface(),accent:this.accent(),
      onConversation:(id:string)=>{const channel=this.data.channels.find((c:Channel)=>c.id===id);if(channel){this.noticeDetail=false;this.page='messages';this.act(()=>this.openChat(channel));}}
    }).layoutWeight(1).padding({left:16,right:16,bottom:12})
  }
  @Builder private preferenceRow(icon:Resource, zh:string, en:string, click:()=>void, hint:string = '') {
    Row({space:14}) {
      SymbolGlyph(icon).fontSize(21).fontColor([this.dark()?'#A9C9FF':this.accent()])
      Column({space:4}) {
        Text(this.label(zh,en)).fontSize(16).fontColor(this.palette(5)).width('100%')
        if(hint){Text(hint).fontSize(13).fontColor(this.dark()?'#B3C2DB':'#566882').width('100%')}
      }.layoutWeight(1).alignItems(HorizontalAlign.Start)
      SymbolGlyph($r('sys.symbol.chevron_right')).fontSize(13).fontColor([this.dark()?'#A6B4C9':'#687D97'])
    }.width('100%').constraintSize({minHeight:54}).padding({left:18,right:18,top:12,bottom:12})
      .accessibilityGroup(true).focusable(true).onClick(click)
  }
  @Builder private preferenceDivider() {
    Divider().strokeWidth(0.5).color(this.dark()?'#38506A':'#DEE6F2').margin({left:52,right:16})
  }
  @Builder private meView() {
    Scroll(){Column({space:8}){
      Text(this.label('我','Me')).fontSize(28).fontWeight(FontWeight.Bold).fontColor(this.palette(5)).width('100%').textAlign(TextAlign.Start).margin({top:8,bottom:16})
      Row({space:16}){this.avatar(this.data.me,60);Column({space:6}){Text(this.data.me.name).fontSize(22).fontWeight(FontWeight.Bold).fontColor(this.palette(5)).width('100%').textAlign(TextAlign.Start);Text(this.data.me.email||this.label('管理个人资料','Manage your profile')).fontSize(13).fontColor(this.listMuted()).width('100%').textAlign(TextAlign.Start)}.alignItems(HorizontalAlign.Start).layoutWeight(1);Text('›').fontSize(23).fontColor(this.listMuted())}.width('100%').padding(20).backgroundColor(this.surface()).borderRadius(20).onClick(()=>{this.goDetail('profile');this.name=this.data.me.name;this.password='';this.confirmPassword='';})
      this.sectionLabel('设备与权限','Devices & access')
      Column() {
        this.preferenceRow($r('sys.symbol.desktop'),'浏览器与软件','Browser & software',()=>{this.goDetail('software-access');},
          this.label('选择哪些智能体可以打开网页或使用软件','Choose which agents can open websites and use apps'))
        this.preferenceDivider()
        this.preferenceRow($r('sys.symbol.folder'),'电脑与文件夹权限','Computers & folder access',()=>{this.goDetail('computer-access');})
        this.preferenceDivider()
        this.preferenceRow($r('sys.symbol.pad_and_iphone'),'我的设备','My devices',()=>{this.act(()=>this.openDetail('devices'));})
      }.width('100%').backgroundColor(this.surface()).borderRadius(18).clip(true)
      this.sectionLabel('协作空间','Workspace')
      Column() {
        this.preferenceRow($r('sys.symbol.person_2'),'好友与申请','Friends & requests',()=>{this.goDetail('friends');})
        this.preferenceDivider()
        this.preferenceRow($r('sys.symbol.wand_and_stars'),'智能体与模型','Agents & models',()=>{this.act(()=>this.openDetail('agents'));})
        this.preferenceDivider()
        this.preferenceRow($r('sys.symbol.bookmark'),'记忆','Memory',()=>{this.act(()=>this.openDetail('memories'));})
      }.width('100%').backgroundColor(this.surface()).borderRadius(18).clip(true)
      this.sectionLabel('偏好与数据','Preferences & data')
      Column() {
        this.preferenceRow($r('sys.symbol.paintpalette'),'外观与语言','Appearance & language',()=>{this.goDetail('appearance');})
        this.preferenceDivider()
        this.preferenceRow($r('sys.symbol.bell'),'系统通知','System notifications',()=>{this.openNotificationSettings();},this.notificationSummary())
        if(this.data.me.role==='owner'){
          this.preferenceDivider()
          this.preferenceRow($r('sys.symbol.archivebox'),'备份与恢复','Backup & recovery',()=>{this.goDetail('backups');})
        }
        this.preferenceDivider()
        this.preferenceRow($r('sys.symbol.cloud'),'数据同步','Data sync',()=>{this.goDetail('sync');})
        this.preferenceDivider()
        this.preferenceRow($r('sys.symbol.lock'),'账号与安全','Account & security',()=>{this.goDetail('account');this.name=this.data.me.name;this.password='';this.confirmPassword='';})
      }.width('100%').backgroundColor(this.surface()).borderRadius(18).clip(true)
      Button(this.label('退出登录','Sign out')).width('100%').height(52).fontColor('#D94C6B').backgroundColor(this.surface()).borderRadius(16).margin({top:12}).onClick(()=>{this.getUIContext().showAlertDialog({title:this.label('退出登录？','Sign out?'),message:this.label('本机退出后，服务器上的消息和项目会保留。','Your messages and projects remain on the server.'),primaryButton:{value:this.label('取消','Cancel'),action:()=>{}},secondaryButton:{value:this.label('退出登录','Sign out'),action:()=>{this.act(()=>this.signout());}}});})
      Text(this.label('千机','Qianji')+' · '+CLIENT_VERSION).fontSize(12).fontColor(this.listMuted()).width('100%').textAlign(TextAlign.Center).padding({top:20,bottom:24})
    }.padding({left:18,right:18,top:12,bottom:12}).width('100%').alignItems(HorizontalAlign.Start)}.align(Alignment.TopStart).layoutWeight(1).width('100%').align(Alignment.Top)
  }
  private tabCount(page:string):number{
    return page==='messages'?(this.data.me.messageUnread||0):page==='notifications'?
      Math.max(this.data.me.activityUnread||0,this.data.me.computerPending||0)+(this.data.interactions?.length||0):0;
  }
  @Builder private bottomTab(page:string,title:string,icon:Resource){
    Column({space:4}){
      Stack(){
        SymbolGlyph(icon).fontSize(23).fontColor([this.page===page?this.listAction():this.listMuted()])
        if(this.tabCount(page)>0){
          Row(){this.countBadge(this.tabCount(page))}.translate({x:15,y:-8})
        }
      }.height(27).width(58)
      Text(title).fontSize(12).fontWeight(this.page===page?FontWeight.Medium:FontWeight.Regular)
        .fontColor(this.page===page?this.listAction():this.listMuted())
    }.layoutWeight(1).padding({top:7,bottom:6}).borderRadius(16)
      .backgroundColor(page===this.page?(this.palette(4)):Color.Transparent)
      .focusable(true).accessibilityGroup(true).onClick(()=>{this.noticeDetail=false;this.page=page;this.channelId='';this.detailTrail=[];})
  }
  @Builder private tabs(){
    Row({space:6}){
      this.bottomTab('messages',this.label('消息','Messages'),$r('sys.symbol.message'))
      this.bottomTab('notifications',this.label('通知','Notifications'),$r('sys.symbol.bell'))
      this.bottomTab('me',this.label('我','Me'),$r('sys.symbol.person'))
    }.width('100%').height(72).backgroundColor(this.surface()).padding({left:12,right:12,top:6,bottom:6})
  }
  @Builder private conversationType(direct:boolean){
    Button(direct?this.label('私信','Direct'):this.label('项目群','Group')).layoutWeight(1).height(44)
      .fontSize(15).fontColor(direct===this.direct?this.listAction():this.listMuted())
      .backgroundColor(direct===this.direct?this.surface():Color.Transparent).borderRadius(12)
      .onClick(()=>{if(direct!==this.direct){this.direct=direct;this.selected=[];}})
  }
  @Builder private createConversation() {
    Row({space:4}){
      this.conversationType(true)
      this.conversationType(false)
    }.width('100%').padding(4).borderRadius(16).backgroundColor(this.palette(1))
    if(!this.direct){
      TextInput({placeholder:this.label('项目群名称','Project group name'),text:this.groupName}).fontColor(this.palette(5)).placeholderColor(this.listMuted())
        .backgroundColor(this.surface()).height(48).borderRadius(14).maxLength(60).onChange((value:string)=>{this.groupName=value;})
    }
    Row(){
      Text(this.direct?this.label('选择好友或智能体','Choose a friend or agent'):this.label('选择成员','Choose members')).fontSize(14).fontColor(this.listMuted()).layoutWeight(1)
      Button(this.label('添加好友','Add friends')).fontSize(14).fontColor(this.listAction()).height(44).backgroundColor(Color.Transparent).onClick(()=>{this.goDetail('friends-add');})
    }.width('100%')
    Column(){
      ForEach(this.data.members.filter((member:Person)=>member.id!==this.data.me.id&&member.kind!=='system'&&
        (!this.direct||member.kind==='agent'||!!this.data.social?.friends.some((friend:Person)=>friend.id===member.id))),(member:Person)=>{
        Row({space:12}){
          this.avatar(member,38)
          Text(member.name).fontColor(this.palette(5)).fontSize(16).layoutWeight(1).maxLines(2).textOverflow({overflow:TextOverflow.Ellipsis})
          if(this.direct){SymbolGlyph($r('sys.symbol.chevron_right')).fontSize(14).fontColor([this.listMuted()])}
          else if(this.selected.includes(member.id)){SymbolGlyph($r('sys.symbol.checkmark_circle')).fontSize(21).fontColor([this.listAction()])}
          else{Row().width(19).height(19).borderRadius(10).border({width:1.5,color:this.listMuted()})}
        }.width('100%').padding(14).focusable(true).accessibilityGroup(true).onClick(()=>{
          if(this.direct){this.act(()=>this.messageFriend(member.id));}
          else this.selected=this.selected.includes(member.id)?this.selected.filter((id:string)=>id!==member.id):this.selected.concat([member.id]);
        })
      },(member:Person)=>member.id+member.name+(this.direct?'direct':'group'))
    }.width('100%').backgroundColor(this.surface()).borderRadius(18)
    if(!this.direct){
      Button(this.label('创建项目群','Create group')).width('100%').height(48).backgroundColor(this.accent()).fontColor(Color.White)
        .borderRadius(16).enabled(!this.busy&&this.selected.length>0&&!!this.groupName.trim()).onClick(()=>{this.act(()=>this.createChat());})
    }
  }
  @Builder private groupSettings() {
    if(this.channel()?.kind==='group'){
    Button(this.label('群聊回应规则','How group replies work')).fontColor(this.accent()).backgroundColor(Color.Transparent).onClick(()=>{this.getUIContext().showAlertDialog({title:this.label('群聊回应规则','How group replies work'),message:this.label('群里有多个智能体时，普通消息和 @所有人 只用于讨论。需要操作电脑时，请单独 @ 智能体或指定项目。只有一个智能体时可自动匹配。电脑操作仍需相应授权和审批。','In groups with multiple agents, regular messages and @everyone are for discussion. To use a computer, mention the agent or select a project. A sole agent can be matched automatically. Permissions and approval rules still apply.'),confirm:{value:this.label('知道了','Got it'),action:()=>{}}});})
    }
    Text(this.channel()?this.channelName(this.channel()!):'').fontSize(24).fontWeight(FontWeight.Bold).fontColor(this.palette(5)).width('100%').textAlign(TextAlign.Start)
    this.setting(this.channel()?.kind==='direct'?'会话成员':'群成员',this.channel()?.kind==='direct'?'Participants':'Group members',()=>{this.goDetail('group-members');})
    if(this.hasDeskEntry()){
      this.setting(this.channel()?.kind==='group'?'电脑桌面与授权':'查看桌面',this.channel()?.kind==='group'?'Desktop & sharing':'View desktop',()=>{this.previewDesk();})
    }
    if(this.hasAgents()&&!this.channel()?.dissolved&&!this.pending){
      this.setting('智能体工作会话','Agent work sessions',()=>{this.openWorkSessions();})
      this.setting(this.channel()?.kind==='group'?'群协作与自动审批':'自动审批',this.channel()?.kind==='group'?'Handoffs & approvals':'Auto-approval',()=>{this.openChatApprovals();})
    }
    if(this.channel()?.kind==='group'&&!this.channel()?.dissolved){this.setting('浏览器与软件','Browser & software',()=>{this.goDetail('software-access');})}
    this.setting('项目任务','Project tasks',()=>{this.act(()=>this.openDetail('tasks'));})
    this.setting('项目记忆','Project memory',()=>{this.act(()=>this.openDetail('memories'));})
    this.setting('求助与交接','Help & handoff',()=>{this.helpReason='';this.helpTarget='';this.act(()=>this.openDetail('help'));})
    if(this.channel()?.kind==='group'&&!this.channel()?.dissolved){this.setting('恢复旧任务','Resume earlier tasks',()=>{this.goDetail('task-adoption');})}
    this.setting('会话管理','Manage conversation',()=>{this.goDetail('conversation-management');})
  }
  @Builder private groupMembersView() {
    if(this.channel()?.kind==='group'&&!this.channel()?.dissolved){
      this.setting('电脑操作权限','Computer operation permissions',()=>{this.goDetail('command-permissions');})
      this.setting('自动检查成果','Independent checks',()=>{this.goDetail('verification');})
      if(this.channel()?.owner_id===this.data.me.id||this.data.me.role==='owner'){
        Text(this.label('邀请好友加入项目群','Invite friends to this project')).fontColor(this.palette(5)).fontWeight(FontWeight.Bold)
        ForEach((this.data.social?.friends||[]).filter((person:Person)=>!this.channel()?.members.includes(person.id)),(person:Person)=>{
          Row({space:12}){this.avatar(person);Text(person.name).layoutWeight(1).fontColor(this.palette(5));Button(this.label('邀请','Invite')).enabled(!this.busy).onClick(()=>{this.act(()=>this.inviteFriend(person.id));})}.width('100%').padding(8)
        },(person:Person)=>person.id)
      }
    }
    ForEach(this.data.members.filter((member:Person)=>this.channel()?.members.includes(member.id)),(member:Person)=>{Row({space:12}){
      Row({space:10}){this.avatar(member);Column({space:5}){Text(member.name).fontColor(this.palette(5)).wordBreak(WordBreak.BREAK_ALL);Text(this.channel()?.roles?.[member.id]||member.role).fontColor(this.listMuted()).fontSize(12).wordBreak(WordBreak.BREAK_ALL)}.layoutWeight(1).alignItems(HorizontalAlign.Start)}.layoutWeight(1).onClick(()=>{this.tapParticipant(member);})
      if(member.id!==this.data.me.id&&member.kind!=='system'){Button(this.label('私信','Chat')).fontColor(this.accent()).backgroundColor(Color.Transparent).enabled(!this.busy).onClick(()=>{this.act(()=>this.messageFriend(member.id));})}
    }.padding(10).width('100%')},(member:Person)=>member.id)
  }
  @Builder private conversationManagement() {
    this.hint('请先核对并输入下面的会话名。清空记录后无法在本机撤销。','Enter the name below to confirm. Clearing history cannot be undone here.')
    Text(this.channel()?.name||'').width('100%').padding(14).backgroundColor(this.surface()).borderRadius(14).wordBreak(WordBreak.BREAK_ALL).fontColor(this.palette(5)).copyOption(CopyOptions.InApp)
    TextInput({placeholder:this.label('输入会话名称','Conversation name'),text:this.destructiveConfirm}).fontColor(this.palette(5)).placeholderColor(this.listMuted()).backgroundColor(this.surface()).onChange((value:string)=>{this.destructiveConfirm=value;})
    ForEach(['clear','hide','dissolve'],(operation:string)=>{if(operation!=='dissolve'||this.channel()?.kind==='group'){
      Button(operation==='clear'?this.label('清空我的记录','Clear my history'):operation==='hide'?this.label('移除会话','Remove conversation'):this.label('解散项目群','Dissolve group')).backgroundColor(this.surface()).fontColor('#D94C6B').width('100%').enabled(!this.busy&&this.destructiveConfirm===this.channel()?.name).onClick(()=>{this.act(async()=>{await this.api.json<Ok>('/channels/'+this.channelId+'/'+operation,'POST',{confirm:this.channel()?.name || ''} as ConfirmBody);this.detail='';this.channelId='';this.messages=[];await this.loadState();});})
    }})
  }
  @Builder private profileSettings() {
    Row({space:16}){this.avatar(this.data.me,64);this.action('更换头像','Change photo',()=>{this.act(async()=>{await changeAvatar(this.context(),this.api);await this.loadState();});})}
    TextInput({placeholder:this.label('显示名称','Display name'),text:this.name}).fontColor(this.palette(5)).placeholderColor(this.listMuted()).backgroundColor(this.surface()).maxLength(40).onChange((value:string)=>{this.name=value;})
    Button(this.label('保存资料','Save profile')).width('100%').height(48).borderRadius(14).backgroundColor(this.accent()).fontColor(Color.White).enabled(!this.busy).onClick(()=>{this.act(async()=>{const body:ProfileBody={name:this.name,language:this.language,version:this.data.me.profileVersion||0};await this.api.json<Ok>('/account/profile','PUT',body);await this.loadState();});})
  }
  @Builder private accountSettings() {
    this.sectionLabel('登录邮箱','SIGN-IN EMAIL')
    Text(this.data.me.email||'—').fontSize(16).fontColor(this.palette(5)).width('100%').textAlign(TextAlign.Start).padding(18).backgroundColor(this.surface()).borderRadius(16)
    this.setting('修改密码','Change password',()=>{this.goDetail('password');this.password='';this.confirmPassword='';})
  }
  @Builder private passwordSettings() {
    TextInput({placeholder:this.label('当前密码','Current password'),text:this.password}).fontColor(this.palette(5)).placeholderColor(this.listMuted()).backgroundColor(this.surface()).type(InputType.Password).onChange((value:string)=>{this.password=value;})
    TextInput({placeholder:this.label('新密码（8–12 位）','New password (8–12 characters)'),text:this.confirmPassword}).fontColor(this.palette(5)).placeholderColor(this.listMuted()).backgroundColor(this.surface()).type(InputType.Password).maxLength(12).onChange((value:string)=>{this.confirmPassword=value;})
    this.hint('修改后，其他设备需要重新登录。','Changing your password signs you out on other devices.')
    this.action('修改密码','Change password',()=>{this.act(async()=>{const body:PasswordBody={currentPassword:this.password,newPassword:this.confirmPassword};await this.api.json<Ok>('/account/password','POST',body);this.password='';this.confirmPassword='';this.error=this.label('密码已更新','Password updated');});})
  }

  private modelIds(profile:AgentProfile):string[] { const ids:string[]=[];for(const snapshot of profile.snapshots)if(!snapshot.stale)for(const model of snapshot.models)if(!ids.includes(model.id))ids.push(model.id);return ids; }
  private modelOptions(profile:AgentProfile):SelectOption[] {const options:SelectOption[]=[{value:this.label('自动选择合适模型','Choose a suitable model')}];for(const id of this.modelIds(profile))options.push({value:id});return options;}
  @Builder private agentsView() {
    this.hint('先在电脑上登录智能体，再选择模型或发私信。操作文件和软件需要单独授权。','Sign in to an agent on your computer, then choose a model or send a message. File and app access need separate permissions.')
    if(!this.profiles.length){this.emptyState('还没有智能体，先添加一个吧','Add your first agent below')}
    ForEach(this.profiles,(profile:AgentProfile)=>{Column({space:12}){
      Row({space:10}){
        this.avatar(this.person(profile.agentId))
        Text(this.person(profile.agentId).name).fontWeight(FontWeight.Bold).fontColor(this.palette(5)).layoutWeight(1).wordBreak(WordBreak.BREAK_ALL)
        Button(this.label('私信','Chat')).fontSize(14).height(44).fontColor(this.listAction()).backgroundColor(Color.Transparent)
          .enabled(!this.busy).onClick(()=>{this.act(()=>this.messageFriend(profile.agentId));})
      }.width('100%')
      if(this.person(profile.agentId).role){Text(this.person(profile.agentId).role).fontSize(13).fontColor(this.listMuted()).wordBreak(WordBreak.BREAK_ALL)}
      if(!profile.snapshots.length){this.hint('还没有连接记录。请在电脑上登录该智能体，并打开千机。','No connection yet. Sign in to this agent on your computer and open Qianji.')}
      ForEach(profile.snapshots,(snapshot:Snapshot)=>{
        Column({space:5}){
          if(snapshot.deviceName){Text(snapshot.deviceName).fontSize(15).fontWeight(FontWeight.Medium).fontColor(this.palette(5)).wordBreak(WordBreak.BREAK_ALL)}
          Text((snapshot.stale||!this.online?this.label('上次状态 · ','Last seen · '):'')+this.cliStatus(snapshot.status)).fontSize(14).fontColor(this.listMuted())
          if(hasCurrentUsage(snapshot,this.online)){
            if(snapshot.plan){Text(snapshot.plan).fontSize(13).fontColor(this.listMuted())}
            ForEach(snapshot.quota,(quota:Quota)=>{
              Text(quota.name+' · '+this.label('剩余 ','Remaining ')+(quota.primary?.remainingPercent===null||quota.primary?.remainingPercent===undefined?this.label('未知','Unknown'):quota.primary.remainingPercent.toString()+'%')).fontSize(13).fontColor(this.palette(5)).wordBreak(WordBreak.BREAK_ALL)
            })
          }
          Text(this.label('更新于 ','Updated ')+new Date(snapshot.capturedAt).toLocaleString(this.language==='en'?'en-SG':'zh-CN',{month:'short',day:'numeric',hour:'2-digit',minute:'2-digit'})).fontSize(12).fontColor(this.listMuted())
        }.width('100%').alignItems(HorizontalAlign.Start).padding(12).borderRadius(12).backgroundColor(this.pageBackground())
      })
      Text(this.label('使用的模型','Model')).fontColor(this.listMuted()).fontSize(13)
      Select(this.modelOptions(profile)).width('100%').value(profile.selection.mode==='auto'?this.label('自动选择合适模型','Choose a suitable model'):profile.selection.model||'').onSelect((index:number)=>{this.act(async()=>{const body:ModelSelection={mode:index===0?'auto':'fixed',model:index===0?null:this.modelIds(profile)[index-1],version:profile.selection.version};await this.api.json<ModelSelection>('/agent-profiles/'+profile.agentId+'/selection','PUT',body);this.profiles=await this.api.json<AgentProfile[]>('/agent-profiles');});})
    }.width('100%').alignItems(HorizontalAlign.Start).padding(16).backgroundColor(this.surface()).borderRadius(20)},
      (profile:AgentProfile)=>profile.agentId+'|'+profile.selection.version.toString()+'|'+JSON.stringify(profile.snapshots))
    this.setting('添加智能体','Add an agent',()=>{this.goDetail('add-agent');})
  }
  private listedMemories():Memory[] {
    return this.memories.filter((memory:Memory)=>!memory.deleted&&(!this.channelId||memory.channel_id===this.channelId||memory.user_id===this.data.me.id));
  }
  @Builder private memoryView() {
    this.action('添加记忆','Add memory',()=>{this.memoryId=util.generateRandomUUID(true);this.memoryTitle='';this.memoryContent='';this.memoryVersion=0;this.memoryChannelId=this.channelId||null;this.goDetail('edit-memory');})
    if(!this.listedMemories().length){this.emptyState('还没有记忆，添加后可在你的设备间同步','Add your first memory to keep it across devices')}
    ForEach(this.listedMemories(),(memory:Memory)=>{Column({space:8}){Text(memory.title).fontSize(17).fontWeight(FontWeight.Bold).fontColor(this.palette(5));Text(memory.content).fontSize(14).fontColor(this.listMuted()).wordBreak(WordBreak.BREAK_ALL).copyOption(CopyOptions.InApp);Text(memory.channel_id?this.label('项目共享','Shared with project'):this.label('个人记忆','Personal memory')).fontSize(11).fontColor(this.accent())}.width('100%').alignItems(HorizontalAlign.Start).padding(18).backgroundColor(this.surface()).borderRadius(20).onClick(()=>{if(memory.user_id===this.data.me.id){this.memoryId=memory.id;this.memoryTitle=memory.title;this.memoryContent=memory.content;this.memoryVersion=memory.version;this.memoryChannelId=memory.channel_id;this.goDetail('edit-memory');}})},(memory:Memory)=>memory.id+memory.version.toString())
  }
  @Builder private detailView() {
    Column(){
      if(this.detail!=='work-sessions'||this.workEditor){this.header(this.detailTitle(),()=>{this.backDetail();})}
      Scroll(this.detailScroll){Column({space:16}){
      if(this.detail==='phone-notifications'){
        this.phoneNotificationView()
      }else if(this.detail==='sync'){
        Column({space:14}){
          Text(this.online?'✓':'↻').fontSize(38).fontColor(this.accent())
          Text(this.online?this.label('内容已同步','Your content is synced'):this.label('正在重新连接','Reconnecting')).fontSize(22).fontWeight(FontWeight.Bold).fontColor(this.palette(5))
          Text(this.label('消息、文件与记忆会随账号自动同步。','Messages, files and memory sync automatically with your account.')).fontSize(14).lineHeight(22).fontColor(this.listMuted()).textAlign(TextAlign.Center)
        }.width('100%').padding({top:32,bottom:28}).alignItems(HorizontalAlign.Center)
        this.setting('检查同步状态','Check sync status',()=>{this.act(async()=>{await this.loadState();});})
        Row(){this.action('使用自建服务器','Use a private server',()=>{this.goDetail('connection');})}.width('100%').justifyContent(FlexAlign.Center)
      }
      else if(this.detail==='connection-help'){this.connectionHelp()}
      else if(this.detail==='connection'){this.connectionForm()}
      else if(this.detail==='create'){this.createConversation()}
      else if(this.detail==='group'){this.groupSettings()}
      else if(this.detail==='group-members'){this.groupMembersView()}
      else if(this.detail==='account'){this.accountSettings()}
      else if(this.detail==='profile'){this.profileSettings()}
      else if(this.detail==='password'){this.passwordSettings()}
      else if(this.detail==='conversation-management'){this.conversationManagement()}
      else if(this.detail==='friends'||this.detail.startsWith('friends-')){NativeFriends({page:this.detail==='friends'?'contacts':this.detail.slice(8),onNavigate:(page:string)=>{this.goDetail('friends-'+page);},api:this.api,language:this.language,foreground:this.foreground(),surface:this.surface(),accent:this.accent(),onChanged:async()=>{await this.loadState();},onDirect:async(id:string)=>{await this.messageFriend(id);}})}
      else if(this.detail==='task-adoption'){NativeTaskAdoption({api:this.api,channelId:this.channelId,language:this.language,foreground:this.foreground(),surface:this.surface(),accent:this.accent()})}
      else if(this.detail==='verification'){NativeVerificationPanel({api:this.api,channelId:this.channelId,language:this.language,foreground:this.foreground(),surface:this.surface(),accent:this.accent()})}
      else if(this.detail==='backups'||this.detail.startsWith('backups-')){NativeBackupPanel({api:this.api,language:this.language,foreground:this.foreground(),surface:this.surface(),accent:this.accent(),page:this.detail==='backups'?'overview':this.detail.slice(8),onNavigate:(page:string)=>{this.goDetail('backups-'+page);}})}
      else if(this.detail==='work-sessions'){
        NativeWorkSessions({
          api:this.api,channelId:this.channelId,channelName:this.channel()?this.channelName(this.channel()!):'',
          group:this.channel()?.kind==='group',members:this.data.members.filter((item:Person)=>this.isWorkAgent(item.id)),
          avatars:$avatars,targets:this.executionTargets,preferredAgent:this.workAgent,editor:$workEditor,
          preferredWorkspace:this.effectiveTarget()?.agentId===this.workAgent?this.effectiveTarget()?.workspaceId||'':'',
          chatOnly:this.textOnly||this.targetInvalid,blocked:this.busy,
          language:this.language,foreground:this.foreground(),surface:this.surface(),accent:this.accent(),
          onTop:()=>{this.detailScroll.scrollEdge(Edge.Top);},onError:(e:Error)=>{this.report(e);},
          onContinue:(agentId:string,target:ComputerTarget|undefined,currentId:string)=>{this.act(()=>this.continueWork(agentId,target,currentId));},
          section:$profileTab,onClose:()=>{this.backDetail();},onAgent:(id:string)=>{this.workAgent=id;},
          onPreview:()=>{this.detailScroll.scrollEdge(Edge.Top);this.previewDesk();},
          onManage:()=>{this.openChatApprovals();}
        })
      }
      else if(this.detail==='chat-approvals'){
        ChatApprovals({
          targets:$executionTargets,avatars:$avatars,members:this.data.members,channelId:this.channelId,
          chatName:this.channel()?this.channelName(this.channel()!):'',isGroup:this.channel()?.kind==='group',
          loading:this.targetLoading,ready:this.approvalReady(),busy:this.busy,chatOnly:this.textOnly,
          selectedWorkspace:this.previewTarget()?.workspaceId||'',selectedAgent:this.previewTarget()?.agentId||'',
          language:this.language,foreground:this.foreground(),surface:this.surface(),accent:this.accent(),
          onRefresh:()=>{this.error='';this.reloadTargets();},
          onManage:()=>{this.goDetail('computer-access');},
          onDecision:(change:ChatApprovalChange)=>{this.act(()=>this.saveChatApproval(change));},
          onHandoff:(change:HandoffChange)=>{this.act(()=>this.saveHandoff(change));}
        })
      }
      else if(this.detail==='computer-access'||this.detail==='computer-approvals'||this.detail==='command-permissions'||this.detail==='software-access'){
        NativeComputerAccess({
          avatars:$avatars,
          api:this.api, channels:this.data.channels, channelId:this.channelId, selected:$accessFolder, agent:$accessAgent,
          approvalsOnly:this.detail==='computer-approvals', softwareOnly:this.detail==='software-access', noticeKey:this.reviewKey,
          language:this.language, foreground:this.foreground(), surface:this.surface(), accent:this.accent(),
          onTop:()=>{this.detailScroll.scrollEdge(Edge.Top);},
          onChange:()=>{this.act(async()=>{await this.loadState();if(this.channelId&&this.hasAgents())await this.reloadTargets();});}
        })
        if(this.detail==='command-permissions'&&!this.accessFolder){
          NativeCommandPermissions({api:this.api,channelId:this.channelId,language:this.language,foreground:this.foreground(),surface:this.surface(),accent:this.accent()})
        }
      }
      else if(this.detail==='agents'){this.agentsView()}
      else if(this.detail==='memories'){this.memoryView()}
      else if(this.detail==='help'){
        if(!this.helpItems.length){this.emptyState('暂无求助或交接请求','No requests for help or handoff.')}
        ForEach(this.helpItems,(help:NativeHelp)=>{
          Column({space:10}){
            Text(help.question).fontSize(18).fontWeight(FontWeight.Bold).fontColor(this.palette(5))
            Text(this.helpState(help.state)).fontSize(12).fontColor(this.accent())
            Text(help.checkpoint).fontSize(14).fontColor(this.palette(5))
            Text(help.acceptance).fontSize(13).fontColor(this.listMuted())
            if(this.helpCanManage&&help.state==='human'){
              TextArea({placeholder:this.label('决定与原因','Decision and reason'),text:this.helpReason}).fontColor(this.palette(5)).placeholderColor(this.listMuted()).backgroundColor(this.surface()).height(100).maxLength(2000).onChange((value:string)=>{this.helpReason=value;})
              Flex({wrap:FlexWrap.Wrap}){
                this.action('继续原任务','Resume',()=>{this.act(()=>this.decideHelp(help,'retry'));})
                this.action('暂停','Pause',()=>{this.act(()=>this.decideHelp(help,'pause'));})
                this.action('取消任务','Cancel task',()=>{this.act(()=>this.decideHelp(help,'cancel'));})
              }
              if(this.helpAgents.length){
                Select(this.handoffOptions()).value(this.helpTarget?this.person(this.helpTarget).name:this.label('选择接替成员','Select a replacement')).onSelect((index:number)=>{this.helpTarget=this.helpAgents[index];})
                this.action('在原工作区交接','Hand off in original workspace',()=>{this.act(()=>this.decideHelp(help,'handoff'));})
              }
            }
          }.padding(16).width('100%').alignItems(HorizontalAlign.Start).backgroundColor(this.surface()).borderRadius(20)
        },(help:NativeHelp)=>help.id+help.version.toString()+help.state)
      }
      else if(this.detail==='edit-memory'){
        this.hint(this.memoryChannelId?'这条记忆将与项目成员共享。':'个人记忆会在你的设备间同步。',this.memoryChannelId?'This memory is shared with project members.':'Personal memories sync across your devices.')
        TextInput({placeholder:this.label('标题','Title'),text:this.memoryTitle}).fontColor(this.palette(5)).placeholderColor(this.listMuted()).backgroundColor(this.surface()).maxLength(120).onChange((value:string)=>{this.memoryTitle=value;})
        TextArea({placeholder:this.label('需要记住的内容','What should be remembered?'),text:this.memoryContent}).fontColor(this.palette(5)).placeholderColor(this.listMuted()).backgroundColor(this.surface()).maxLength(16000).height(260).onChange((value:string)=>{this.memoryContent=value;})
        this.action('保存记忆','Save memory',()=>{this.act(async()=>{const body:MemoryBody={id:this.memoryId,title:this.memoryTitle,content:this.memoryContent,version:this.memoryVersion,deleted:false,channelId:this.memoryChannelId};await this.api.json<Ok>('/memories','PUT',body);await this.openDetail('memories');});})
      }else if(this.detail==='devices'){
        this.hint('登录同一账号的设备会同步消息。只有已连接并获授权的电脑可以执行任务。','Devices on this account sync messages. Tasks run only on connected computers with your permission.')
        this.sectionLabel('执行任务的电脑','Computers for tasks')
        if(!this.runners.length){this.hint('还没有连接电脑。请在电脑上登录千机并连接智能体。','No computer connected. Sign in to Qianji on your computer and connect an agent.')}
        ForEach(this.runners,(device:RunnerDevice)=>{
          Column({space:6}){
            Text(device.name).fontSize(16).fontWeight(FontWeight.Medium).fontColor(this.palette(5)).wordBreak(WordBreak.BREAK_ALL)
            Text(device.revoked?this.label('已撤销连接','Revoked'):device.online?this.label('在线','Online'):this.label('离线','Offline'))
              .fontSize(13).fontColor(device.online&&!device.revoked?(this.dark()?'#82DBBF':'#12664A'):this.listMuted())
          }.width('100%').padding(16).alignItems(HorizontalAlign.Start).backgroundColor(this.surface()).borderRadius(18)
        },(device:RunnerDevice)=>device.id+device.name+device.online.toString()+device.revoked.toString())
        this.sectionLabel('登录过的设备','Devices on this account')
        if(!this.devices.length){this.hint('还没有设备记录。','No device history yet.')}
        ForEach(this.devices,(device:ClientDevice)=>{
          Column({space:6}){
            Text(device.name+(device.id===this.settings?.installationId?this.label(' · 本机',' · This device'):'')).fontWeight(FontWeight.Medium)
              .fontColor(this.palette(5)).fontSize(16).wordBreak(WordBreak.BREAK_ALL)
            Text(device.platform+(device.client_version?' · '+this.label('千机 ','Qianji ')+device.client_version:'')).fontSize(13).fontColor(this.listMuted()).wordBreak(WordBreak.BREAK_ALL)
            Text(this.label('最近连接 ','Last connected ')+new Date(device.last_seen).toLocaleString()).fontSize(12).fontColor(this.listMuted())
          }.width('100%').padding(16).alignItems(HorizontalAlign.Start).backgroundColor(this.surface()).borderRadius(18)
        },(device:ClientDevice)=>device.id+device.last_seen.toString())
      }else if(this.detail==='tasks'){
        if(!this.tasks.some((task:NativeTask)=>!['coordinate','reply','help_reply'].includes(task.purpose||'work'))){
          this.emptyState('这里会显示项目任务和处理进度','Project tasks and progress will appear here.')
        }
        ForEach(this.tasks.filter((task:NativeTask)=>!["coordinate","reply","help_reply"].includes(task.purpose||"work")),(task:NativeTask)=>{Column({space:8}){
          Text(task.title).fontWeight(FontWeight.Bold).fontColor(this.palette(5))
          Text(this.taskStatus(task.state)).fontSize(12).fontColor(this.accent())
          Text(task.goal).fontSize(14).fontColor(this.listMuted())
          if(task.verification){Text(verificationStateLabel(task.verification.state,this.language)).fontColor(this.accent()).fontSize(13)}
          this.action('查看结果与核验','View result and checks',()=>{this.expandedTask=this.expandedTask===task.id?'':task.id;})
          if(this.expandedTask===task.id){if(!task.result&&!task.verification){this.hint('还没有任务结果。','No results yet.')}if(task.result){Text(task.result).fontColor(this.palette(5)).fontSize(14).copyOption(CopyOptions.LocalDevice)}if(task.verification){this.verificationEvidence(task.verification)}}
          if(this.data.me.role==='owner'||task.creator_id===this.data.me.id){
            if(task.state==='verifying'){this.action('暂停核验','Pause verification',()=>{this.act(()=>this.taskAction(task,'pause'));})}
            if(task.state==='review'){this.action('确认任务结果','Accept task result',()=>{this.act(()=>this.taskAction(task,'accept'));})}
          }
        }.width('100%').padding(16).alignItems(HorizontalAlign.Start).backgroundColor(this.surface()).borderRadius(18)},(task:NativeTask)=>task.id+task.version.toString()+task.state)
      }else if(this.detail==='appearance'){
        this.sectionLabel('个性化','PERSONALIZATION')
        this.setting('主题与颜色','Theme & colors',()=>{this.goDetail('theme');})
        this.setting('界面语言','Language',()=>{this.goDetail('language');})
      }else if(this.detail==='theme'){
        this.sectionLabel('界面主题','INTERFACE THEME')
        Flex({wrap:FlexWrap.Wrap}){
          ForEach(['classic','apricot','grove','wisteria','bay','peony'],(key:string)=>{
            Column(){
              Column({space:6}){
                Row(){
                  Column(){
                    Circle().width(9).height(9).fill(themePalette(key,this.dark())[7]).margin({top:8})
                  }.width('23%').height(60).backgroundColor(themePalette(key,this.dark())[1])
                  Column({space:5}){
                    Row().width('64%').height(11).backgroundColor(themePalette(key,this.dark())[3]).borderRadius(6).alignSelf(ItemAlign.Start)
                    Row().width('52%').height(12).backgroundColor(themePalette(key,this.dark())[4]).borderRadius(6).alignSelf(ItemAlign.End)
                    Row().width('100%').height(9).backgroundColor(themePalette(key,this.dark())[3]).borderRadius(5)
                  }.layoutWeight(1).padding(6)
                }.width('100%').height(60).backgroundColor(themePalette(key,this.dark())[0]).borderRadius(10).clip(true)
                Text(this.themeName(key)+((this.data.appearance.theme||'classic')===key?' ✓':'')).fontSize(13).fontColor(this.palette(5))
              }.padding(5).width('100%').borderRadius(14).backgroundColor(this.surface())
              .border({width:2,color:(this.data.appearance.theme||'classic')===key?this.accent():Color.Transparent})
            }.width('33.33%').padding(3).accessibilityText(this.themeName(key))
            .onClick(()=>{this.act(()=>this.preference(this.data.appearance.mode,this.themeAccent(key),key));})
          },(key:string)=>key+'-'+this.data.appearance.theme+'-'+this.dark().toString()+'-'+this.language+'-'+this.data.appearance.accent)
        }.width('100%')
        this.sectionLabel('明暗模式','APPEARANCE')
        ForEach(['light','dark','system'],(mode:string)=>{Row(){Text(mode==='light'?this.label('浅色','Light'):mode==='dark'?this.label('深色','Dark'):this.label('跟随系统','System')).layoutWeight(1).fontColor(this.palette(5)).textAlign(TextAlign.Start);if(this.data.appearance.mode===mode){Text('✓').fontColor(this.accent())}}.width('100%').padding(18).backgroundColor(this.surface()).borderRadius(16).onClick(()=>{this.act(()=>this.preference(mode,this.data.appearance.accent));})})
        this.sectionLabel('强调色','ACCENT COLOR')
        Flex({wrap:FlexWrap.Wrap}){
          ForEach(['ocean','violet','jade','rose','amber','lagoon','iris','slate'],(accent:string)=>{
            Column({space:6}){
              Text(accent===this.data.appearance.accent?'✓':'')
                .fontWeight(FontWeight.Bold).fontSize(20).fontColor(Color.White)
                .width(38).height(38).borderRadius(19).textAlign(TextAlign.Center)
                .backgroundColor(this.themeColor(accent))
              Text(this.accentTitle(accent)).fontSize(13).fontColor(this.palette(5)).maxLines(2)
            }.width('25%').padding({top:10,bottom:10}).borderRadius(14)
            .backgroundColor(accent===this.data.appearance.accent?this.surface():Color.Transparent)
            .accessibilityText(this.accentTitle(accent)+(accent===this.data.appearance.accent?this.label('，已选中',', selected'):''))
            .onClick(()=>{this.act(()=>this.preference(this.data.appearance.mode,accent));})
          },(accent:string)=>accent+'-'+this.data.appearance.accent+'-'+this.dark().toString()+'-'+this.language)
        }.width('100%')
      }else if(this.detail==='language'){
        ForEach(['zh-CN','en'],(language:string)=>{Row(){Text(language==='en'?'English':'简体中文').fontColor(this.palette(5)).layoutWeight(1).textAlign(TextAlign.Start);if(this.language===language){Text('✓').fontColor(this.accent())}}.width('100%').padding(18).backgroundColor(this.surface()).borderRadius(16).onClick(()=>{this.act(async()=>{const body:ProfileBody={name:this.data.me.name,language,version:this.data.me.profileVersion||0};await this.api.json<Ok>('/account/profile','PUT',body);await this.loadState();});})})
      }else if(this.detail==='add-agent'){
        this.hint('选择电脑上使用的智能体，给它起个名字。','Choose an agent you use on your computer and give it a name.')
        this.sectionLabel('智能体类型','Agent type')
        Select(this.cliNames.map((name:string)=>({value:name==='Other CLI'?this.label('自定义智能体','Custom agent'):name} as SelectOption))).width('100%').value(this.agentProvider==='custom'?this.label('自定义智能体','Custom agent'):this.cliNames[this.cliIds.indexOf(this.agentProvider)]).onSelect((index:number)=>{this.agentAdvanced=false;this.agentProvider=this.cliIds[index];this.agentCommand=this.cliCommands[index];this.adapter=this.cliAdapters[index];if(!this.agentName||this.cliNames.includes(this.agentName))this.agentName=index===8?'':this.cliNames[index];})
        TextInput({placeholder:this.label('智能体名称','Agent name'),text:this.agentName}).fontColor(this.palette(5)).placeholderColor(this.listMuted()).backgroundColor(this.surface()).onChange((value:string)=>{this.agentName=value;})
        TextInput({placeholder:this.label('默认角色（项目内可调整）','Default role (customizable per project)'),text:this.agentRole}).fontColor(this.palette(5)).placeholderColor(this.listMuted()).backgroundColor(this.surface()).onChange((value:string)=>{this.agentRole=value;})
        if(this.agentProvider!=='custom'){
          Button(this.agentAdvanced?this.label('收起连接设置','Hide connection settings'):this.label('连接设置','Connection settings'))
            .height(44).fontSize(15).backgroundColor(Color.Transparent).fontColor(this.accent())
            .onClick(()=>{this.agentAdvanced=!this.agentAdvanced;})
        }
        if(this.agentProvider==='custom'||this.agentAdvanced){
          this.sectionLabel('启动命令名称','Command name')
          TextInput({placeholder:this.label('启动命令，例如 codex','Command name, e.g. codex'),text:this.agentCommand}).fontColor(this.palette(5)).placeholderColor(this.listMuted()).backgroundColor(this.surface()).onChange((value:string)=>{this.agentCommand=value;})
        }
        if(this.agentProvider==='custom'){this.sectionLabel('连接方式','Connection method');Select([{value:this.label('手动配置','Manual')},{value:'ACP'}]).width('100%').value(this.adapter==='acp'?'ACP':this.label('手动配置','Manual')).onSelect((index:number)=>{this.adapter=['manual','acp'][index];})}
        Text(this.label('请在电脑上登录这个智能体，再打开千机。操作文件或软件需要你另外授权。','Sign in to this agent on your computer and open Qianji. File and app access requires your permission.')).fontSize(13).fontColor(this.listMuted())
        Button(this.label('添加智能体','Add agent')).width('100%').height(48).fontColor(Color.White).backgroundColor(this.accent()).borderRadius(14).enabled(!this.busy&&this.agentName.trim().length>0).onClick(()=>{this.act(async()=>{if(!/^[A-Za-z0-9_.-]{1,80}$/.test(this.agentCommand)){this.agentAdvanced=true;throw new Error(this.label('请填写正确的启动命令名称。','Check the command name.'));}const body:AgentBody={name:this.agentName,role:this.agentRole,provider:this.agentProvider,adapter:this.adapter,commandName:this.agentCommand};await this.api.json<Ok>('/agents','POST',body);await this.loadState();await this.openDetail('agents');});})
      }
    }.width('100%').padding({left:this.viewportWidth<360?14:20,right:this.viewportWidth<360?14:20,top:12,bottom:28}).alignItems(HorizontalAlign.Start)}.align(Alignment.TopStart).layoutWeight(1).width('100%')}.layoutWeight(1).width('100%').alignItems(HorizontalAlign.Start)
  }
  private handoffOptions():SelectOption[] { return this.helpAgents.map((id:string) => ({value:this.person(id).name} as SelectOption)); }
  private helpState(state:string):string {
    return state==='awaiting_stop'?this.label('等待原电脑停止','Waiting for the computer to stop'):state==='consulting'?this.label('群内讨论中','Discussing in the group'):state==='reviewing'?this.label('负责成员正在核对','Checking the advice'):state==='human'?this.label('等待你处理','Needs your decision'):state==='resolved'?this.label('建议核对结束','Advice review finished'):state==='handed_off'?this.label('已交接','Handed off'):state==='paused'?this.label('已暂停','Paused'):this.label('已取消','Cancelled');
  }
  private async decideHelp(help:NativeHelp,action:string):Promise<void> {
    const body:HelpDecision={version:help.version,action,reason:this.helpReason,agentId:this.helpTarget||undefined};
    await this.api.json<NativeHelp>('/help/'+help.id,'PATCH',body);await this.openDetail('help');
  }
  private async taskAction(task:NativeTask,action:string):Promise<void>{
    const channel=this.channelId,body:NativeTaskAction={version:task.version,action};await this.api.json<Ok>('/tasks/'+task.id,'PATCH',body);
    const tasks=await this.api.json<NativeTask[]>('/tasks?channelId='+channel);if(this.channelId===channel&&this.detail==='tasks')this.tasks=tasks;
  }
  @Builder private verificationEvidence(value:NativeVerificationEvidence){
    Column({space:8}){
      Text(value.profile.name+' · '+value.deviceName).fontColor(this.palette(5)).fontWeight(FontWeight.Bold)
      if(value.receipt){
        ForEach(value.receipt.checks,(check:VerificationCheckResult)=>{Text((value.profile.checks.find((item:VerificationCheck)=>item.id===check.id)?.name||check.id)+' · '+(check.status==='passed'?this.label('已通过','Passed'):this.label('未通过','Failed'))).fontColor(this.palette(5)).fontSize(13)},(check:VerificationCheckResult)=>check.id)
        if(value.receipt.subjectHash){Text(this.label('成果版本：','Artifact version: ')+value.receipt.subjectHash.slice(0,16)+' · '+value.receipt.fileCount.toString()+this.label('个文件',' files')).fontColor(this.listMuted()).fontSize(12)}
      }
      Text(value.autoAccept?this.label('仅按预先授权采用指定检查结果，不代表整个项目已验收。','Only preauthorized checks are accepted; this does not certify the entire project.'):this.label('自动核验不代替人类确认，本次结果保留人工核对入口。','Automated checks do not replace human confirmation. Manual review remains available.')).fontColor(this.listMuted()).fontSize(12)
    }.width('100%').padding(12).backgroundColor(this.surface()).borderRadius(16).alignItems(HorizontalAlign.Start)
  }
  private detailTitle():string {
    if(this.detail==='connection-help')return this.label('连接帮助','Connection help');
    if(this.detail==='phone-notifications')return this.label('系统通知','System notifications');
    if(this.detail==='work-sessions')return this.label('工作会话','Work sessions');
    if(this.detail==='chat-approvals')return this.channel()?.kind==='group'?this.label('群协作与自动审批','Handoffs & approvals'):this.label('自动审批','Auto-approval');
    if(this.detail==='software-access')return this.label('浏览器与软件','Browser & software');
    if(this.detail==='computer-access'||this.detail==='command-permissions'){
      if(this.accessAgent)return this.label('智能体权限','Agent access');
      if(this.accessFolder)return this.label('文件夹权限','Folder access');
    }
    if(this.detail==='computer-access')return this.label('\u7535\u8111\u4e0e\u6587\u4ef6\u5939\u6743\u9650','Computers & folder access');if(this.detail==='computer-approvals')return this.label('\u7b49\u5f85\u4f60\u6388\u6743','Awaiting your approval');if(this.detail==='sync')return this.label('数据同步','Data sync');if(this.detail==='profile')return this.label('个人资料','Personal profile');if(this.detail==='friends-add')return this.label('添加好友','Add friends');if(this.detail==='friends-code')return this.label('我的好友码','My friend code');if(this.detail==='friends-requests')return this.label('好友申请','Friend requests');if(this.detail==='group-members')return this.label('群成员','Group members');if(this.detail==='password')return this.label('修改密码','Change password');if(this.detail==='conversation-management')return this.label('会话管理','Manage conversation');if(this.detail==='theme')return this.label('主题与颜色','Theme & colors');if(this.detail==='language')return this.label('界面语言','Language');if(this.detail.startsWith('backups-'))return this.detail==='backups-computer'?this.label('接收电脑','Backup computer'):this.detail==='backups-cloud'?this.label('云端备用','Cloud fallback'):this.detail==='backups-history'?this.label('备份记录','Backup history'):this.label('恢复与密钥','Recovery & keys');if(this.detail==='backups')return this.label('\u5907\u4efd\u4e0e\u6062\u590d','Backup & recovery');if(this.detail==='verification')return this.label('\u81ea\u52a8\u6210\u679c\u6838\u9a8c','Independent checks');if(this.detail==='task-adoption')return this.label('\u6062\u590d\u65e7\u7ea6\u5b9a\u4efb\u52a1','Resume earlier tasks');if(this.detail==='command-permissions')return this.label('\u7535\u8111\u64cd\u4f5c\u6743\u9650','Computer operation permissions');if(this.detail==='friends')return this.label('\u597d\u53cb','Friends');return this.baseDetailTitle();}
  private baseDetailTitle():string {return this.detail==='help'?this.label('\u6c42\u52a9\u4e0e\u4ea4\u63a5','Public help'):this.detail==='group'?this.label('会话设置','Conversation settings'):this.detail==='create'?this.label('发起会话','New conversation'):this.detail==='account'?this.label('账号与安全','Account & security'):this.detail==='agents'?this.label('智能体与模型','Agents & models'):this.detail==='devices'?this.label('我的设备','My devices'):this.detail==='tasks'?this.label('项目任务','Project tasks'):this.detail==='appearance'?this.label('外观与语言','Appearance & language'):this.detail==='memories'||this.detail==='edit-memory'?this.label('记忆','Memory'):this.detail==='add-agent'?this.label('添加智能体','Add agent'):this.label('服务器连接','Server connection');}
  private showPendingApprovals():boolean {
    if((this.data.me.computerPending||0)<1)return false;
    if(this.detail)return this.detail==='chat-approvals';
    // The inbox already lists the pending request. Keep the shortcut in chat,
    // not above the same request or over the computer picker.
    return this.page!=='notifications'&&!this.targetMenu;
  }
  @Builder private content() {
    Column() {
      if(this.busy){Progress({value:50,total:100,type:ProgressType.Linear}).color(this.accent()).width('100%').height(2)}
      if(this.error){Text(this.error).fontSize(13).fontColor(this.dark()?'#FFA8AE':'#AE2943').padding(12).width('100%').backgroundColor(this.surface()).wordBreak(WordBreak.BREAK_ALL).onClick(()=>{this.error='';})}
      if(this.ready&&!this.liveList&&!(this.detail==='work-sessions'&&this.workEditor)&&(this.data.interactions?.length||this.showPendingApprovals())){
        Row({space:8}){
          if(this.showPendingApprovals()){
            Button(this.label('待审批','Approvals')+' · '+(this.data.me.computerPending||0).toString()).fontColor(Color.White)
              .backgroundColor(this.accent()).fontSize(14).height(44).layoutWeight(1).borderRadius(14).onClick(()=>{this.openPendingApprovals();})
          }
          if(this.data.interactions?.length){
            Button(this.label('待你处理','Action needed')+' · '+(this.data.interactions?.length||0).toString()).fontColor(Color.White)
              .backgroundColor(this.accent()).fontSize(14).height(44).layoutWeight(1).borderRadius(14)
              .onClick(()=>{this.liveList=true;this.clearRequest();})
          }
        }.width('94%').margin({left:'3%',top:5})
      }
      if(this.liveList&&this.ready){this.liveRequests()}
      else if(!this.initialized){LoadingProgress().color(this.accent()).width(42).height(42).margin({top:100})}
      else if(this.detail){this.detailView()}
      else if(!this.ready){this.authNavigation();Scroll(){Column(){if(this.settings?.origin){this.loginForm()}else{this.connectionForm()}}.padding({left:24,right:24,top:8,bottom:28}).width('100%').alignItems(HorizontalAlign.Start)}.align(Alignment.TopStart).layoutWeight(1).width('100%')}
      else if(this.channelId&&this.page==='messages'&&this.targetMenu){this.targetSelector()}
      else if(this.channelId&&this.page==='messages'){
        if(this.viewportWidth>=800){Row(){Column(){this.channelList()}.width(300);Column(){this.chatView()}.layoutWeight(1)}.layoutWeight(1).width('100%')}else{this.chatView()}
      }else{Column(){if(this.page==='messages'){this.channelList()}else if(this.page==='notifications'){this.notices()}else{this.meView()}}.layoutWeight(1).width('100%');this.tabs()}
    }.width('100%').height('100%').alignItems(HorizontalAlign.Start).backgroundColor(this.pageBackground()).onAreaChange((oldArea:Area,area:Area)=>{this.viewportWidth=Number(area.width);})
      .accessibilityLevel(this.viewedImage||this.desk ? 'no-hide-descendants' : 'auto')
      .enabled(!this.viewedImage&&!this.desk)
      .visibility(this.desk?Visibility.Hidden:Visibility.Visible)
  }
  build() {
    Stack() {
      this.content()
      if(this.desk&&this.deskReady()){
        NativeDeskPreview({
          api:this.api,channelId:this.channelId,group:this.channel()?.kind==='group',dark:this.dark(),language:this.language,control:this.deskControl,autoEntry:true,
          profileName:this.detail==='work-sessions'?this.person(this.workAgent).name:'',
          profileProvider:this.person(this.workAgent)?.provider||'',profilePortrait:this.avatars[this.workAgent]||'',
          profileSubtitle:this.channel()?.kind==='group'&&this.channel()?this.channelName(this.channel()!):this.label('私信','Private chat'),
          profileAccent:this.accent(),onSection:(key:string)=>{this.profileTab=key;this.closeDesk();},
          current:()=>this.deskReady(),onExit:()=>{this.closeDesk();},
          onUnauthorized:(e:Error)=>{this.closeDesk();if(this.ready&&!this.api.userId)this.report(e);}
        })
      }
      if (this.viewedImage && this.imageAvailable(this.viewedImage)) {
        this.imageCard(this.viewedImage, true)
      }
    }.width('100%').height('100%')
  }
}
