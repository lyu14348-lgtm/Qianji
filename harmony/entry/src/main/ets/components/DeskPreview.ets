import { AgentProfile } from './AgentProfile';
import { window } from '@kit.ArkUI';
import { image } from '@kit.ImageKit';
import { util } from '@kit.ArkTS';
import { ApiFailure, NativeApi } from '../lib/Api';
import { Ok } from '../lib/Models';

interface DeskComputer {installationId:string;name:string;online:boolean;}
interface DeskPerson {id:string;name:string;}
interface DeskGrant {id:string;installationId:string;memberId:string;expires:number;remainingMs:number;active:boolean;}
interface DeskReceived {id:string;name:string;remainingMs:number;}
interface DeskOptions {group:boolean;computers:DeskComputer[];members:DeskPerson[];grants:DeskGrant[];received:DeskReceived[];}
interface DeskRequest {preview?:boolean;channelId:string;installationId?:string;grantId?:string;memberId?:string;minutes?:number;code?:string;}
interface DeskInvite {id:string;code:string;expires:number;remainingMs:number;}
interface DesktopTicket {stage?:number;control?:boolean;preview?:boolean;imageSeq?:number;viewer:string;remainingMs?:number;}
const DAY_MS=86400000;
interface DesktopFrame {stage?:number;control?:boolean;liveEdit?:boolean;directTouch?:boolean;editable?:boolean;imageSeq?:number;ownerPointer?:boolean;textInput?:boolean;adaptive?:boolean;viewReason?:string;seq:number;image:string;canTap?:boolean;tapReady?:boolean;tapSeq?:number;tapResult?:string;tapReason?:string;frameAgeMs?:number;}
interface DesktopPoint {x:number;y:number;}
interface PointerGesture {kind:string;x?:number;y?:number;steps?:number;}
interface DesktopTap {focusSeq?:number;pointer?:PointerGesture;text?:string;viewer:string;seq:number;x:number;y:number;}
interface TouchPair {x:number;y:number;d:number;scale:number;left:number;top:number;kind:string;}
interface Finger {id:number;seq:number;started:number;x:number;y:number;}

// ImageFit.Contain centers an unmodified frame in the image component. Local
// event coordinates and the measured component size are both in viewport units.
export function deskPoint(x:number,y:number,width:number,height:number,frameWidth:number,frameHeight:number):DesktopPoint|undefined{
  if(![x,y,width,height,frameWidth,frameHeight].every((v:number)=>Number.isFinite(v))||
    width<=0||height<=0||frameWidth<=0||frameHeight<=0)return undefined;
  const scale=Math.min(width/frameWidth,height/frameHeight);
  const w=frameWidth*scale,h=frameHeight*scale;
  const u=(x-(width-w)/2)/w,v=(y-(height-h)/2)/h;
  if(!Number.isFinite(u)||!Number.isFinite(v)||u<0.01||v<0.01||u>0.99||v>0.99)return undefined;
  return {x:u,y:v};
}

// Close from the page lifecycle immediately, even when rendering is suspended.
export class DeskPreviewControl {
  stop:()=>void=()=>{};
  back:()=>boolean=()=>false;
}

@Component
export struct NativeDeskPreview {
  api:NativeApi|undefined=undefined;
  group:boolean=false;
  autoEntry:boolean=false;
  profileName:string='';
  profileProvider:string='';
  profilePortrait:string='';
  profileSubtitle:string='';
  profileAccent:string='#247BFF';
  onSection:(key:string)=>void=()=>{};
  private firstList:boolean=true;
  @State private expanded:boolean=false;
  private staged:boolean=false;
  private stage:number=0;
  private adaptive:boolean=false;
  private liveEdit:boolean=false;
  private editTimer:number=-1;
  private acknowledged:string='';
  private submitted:string='';
  private leavingField:boolean=false;
  dark:boolean=false;
  channelId:string='';
  language:string='zh-CN';
  control:DeskPreviewControl=new DeskPreviewControl();
  current:()=>boolean=()=>false;
  onExit:()=>void=()=>{};
  onUnauthorized:(e:Error)=>void=()=>{};
  @State private options:DeskOptions|undefined=undefined;
  @State private busy:boolean=false;
  @State private sharing:boolean=false;
  @State private installationId:string='';
  @State private memberId:string='';
  @State private minutes:string='30';
  @State private invitation:DeskInvite|undefined=undefined;
  @State private screenName:string='';
  private listedAt:number=0;
  private refreshTimer:number=-1;
  private codeTimer:number=-1;
  private codeUntil:number=0;
  @State private code:string='';
  @State private state:string='entry';
  @State private issue:string='';
  @State private canTap:boolean=false;
  @State private textEnabled:boolean=false;
  @State private ownerPointer:boolean=false;
  @State private zoom:number=1;
  @State private shiftX:number=0;
  @State private shiftY:number=0;
  @State private field:DesktopPoint|undefined=undefined;
  private focusSeq:number=0;
  private sentPoint:DesktopPoint|undefined=undefined;
  private direct:boolean=false;
  private imageSeq:number=0;
  private pair:TouchPair|undefined=undefined;
  private pan:Finger|undefined=undefined;
  private panX:number=0;
  private panY:number=0;
  private panning:boolean=false;
  private single:Finger|undefined=undefined;
  private singleTimer:number=-1;
  private swiping:boolean=false;
  private dragging:boolean=false;
  private lastMove:number=0;
  private queuedMove:DesktopPoint|undefined=undefined;
  private queuedAt:number=0;
  private rotation:window.Window|undefined=undefined;
  private beforeRotation:window.Orientation=window.Orientation.UNSPECIFIED;
  private sentMode:string='';
  @State private viewReason:string='';
  @State private composing:boolean=false;
  private focusTimer:number=-1;
  private inputFocused:boolean=false;
  private focusRound:number=0;
  @State private draft:string='';
  @State private tapReady:boolean=false;
  @State private tapping:boolean=false;
  private tapsPaused:boolean=false;
  @State private fresh:boolean=false;
  @State private frameLate:boolean=false;
  @State private pendingTap:number=0;
  @State private tapHint:string='';
  @State private remaining:string='';
  private expiresAt:number=0;
  private hintExpires:number=0;
  private finger:Finger|undefined=undefined;
  private imageWidth:number=0;
  private imageHeight:number=0;
  private viewWidth:number=0;
  private viewHeight:number=0;
  private readyTimer:number=-1;
  private staleTimer:number=-1;
  private responseTimer:number=-1;
  private lastSent:number=0;
  private receivedAt:number=0;
  @State private pixels:image.PixelMap|undefined=undefined;
  private viewer:string='';
  private origin:string='';
  private user:string='';
  private revision:number=0;
  private mounted:boolean=false;
  private timer:number=-1;
  private watchdog:number=-1;
  private expiration:number=-1;
  private seq:number=0;
  private text(zh:string,en:string):string{return this.language==='en'?en:zh;}
  private secure():boolean{return this.origin.startsWith('https://');}
  private account():boolean{
    return !!this.api&&!!this.user&&this.origin===this.api.origin&&this.user===this.api.userId;
  }
  private valid(revision:number):boolean{
    return this.mounted&&this.revision===revision&&this.current()&&this.account()&&this.secure();
  }
  aboutToAppear():void{
    this.mounted=true;
    this.origin=this.api?.origin||'';this.user=this.api?.userId||'';
    this.control.stop=()=>{this.stop();};
    this.control.back=()=>this.back();
    if(!this.secure())this.issue=this.text('请切换到安全连接后再查看电脑。','Use a secure connection to view the desktop.');
    else this.loadOptions();
  }
  aboutToDisappear():void{
    this.mounted=false;
    this.control.stop=()=>{};this.control.back=()=>false;
    this.stop();
  }
  private release():void{
    const old=this.pixels;
    this.pixels=undefined;
    if(old)old.release().catch(()=>{});
  }
  private closeRemote(viewer:string):void{
    if(!viewer||!this.account()||!this.secure())return;
    const request:DesktopTicket={viewer:viewer};
    this.api!.json<Ok>('/desk-view/stop','POST',request).catch(()=>{});
  }
  private async enableRotation(ticket:number):Promise<void>{
    try{
      const ctx=this.getUIContext().getHostContext();
      if(!ctx)return;
      const win=await window.getLastWindow(ctx);
      if(!this.valid(ticket)||!this.expanded||this.rotation)return;
      this.rotation=win;this.beforeRotation=win.getPreferredOrientation();
      await win.setPreferredOrientation(window.Orientation.AUTO_ROTATION);
    }catch(e){ /* Use current orientation on a fixed display. */ }
  }
  private stop():void{
    if(this.rotation)this.rotation.setPreferredOrientation(this.beforeRotation).catch(()=>{});
    this.stage=0;this.staged=false;this.expanded=false;this.liveEdit=false;this.adaptive=false;
    this.rotation=undefined;this.pair=undefined;this.pan=undefined;this.resetZoom();this.imageSeq=0;
    this.revision++;
    this.clearInvite();clearTimeout(this.refreshTimer);this.refreshTimer=-1;
    this.busy=false;this.screenName='';this.tapsPaused=false;this.firstList=false;
    this.expiresAt=0;this.remaining='';this.hintExpires=0;
    this.resetTap();
    this.imageWidth=0;this.imageHeight=0;this.lastSent=0;this.receivedAt=0;
    this.viewWidth=0;this.viewHeight=0;
    clearTimeout(this.timer);clearTimeout(this.watchdog);clearTimeout(this.expiration);
    this.timer=-1;this.watchdog=-1;this.expiration=-1;
    this.code='';this.seq=0;this.release();
    const viewer=this.viewer;this.viewer='';this.closeRemote(viewer);
    this.state='entry';
  }
  private fail(ticket:number,message:string):void{
    if(ticket!==this.revision||!this.mounted)return;
    const refresh=this.state!=='entry'&&!!this.options;
    this.stop();
    this.issue=message;
    if(refresh)this.loadOptions(true);
  }
  private clearInvite():void{
    this.invitation=undefined;this.codeUntil=0;
    clearTimeout(this.codeTimer);this.codeTimer=-1;
  }
  private showInvite(value:DeskInvite,until:number):void{
    this.clearInvite();
    if(until<=Date.now())return;
    this.invitation=value;this.codeUntil=until;
    this.codeTimer=setTimeout(()=>{this.clearInvite();},until-Date.now());
  }
  private entryAllowed():boolean{
    return this.state==='entry'&&!this.busy&&!!this.channelId&&this.valid(this.revision);
  }
  private online():DeskComputer[]{
    return this.options?.computers.filter((c:DeskComputer)=>c.online===true)||[];
  }
  private people():DeskPerson[]{
    return this.options?.members.filter((p:DeskPerson)=>!!p.id&&p.id!==this.user)||[];
  }
  private computerName(id:string):string{
    return this.options?.computers.find((c:DeskComputer)=>c.installationId===id)?.name||this.text('电脑','Computer');
  }
  private personName(id:string):string{
    return this.people().find((p:DeskPerson)=>p.id===id)?.name||this.text('群成员','Group member');
  }
  private expiry(remainingMs:number):string{
    const date=new Date(this.listedAt+remainingMs);
    const time=(date.getMonth()+1).toString()+'/'+date.getDate().toString()+' '+
      date.getHours().toString().padStart(2,'0')+':'+date.getMinutes().toString().padStart(2,'0')+':'+date.getSeconds().toString().padStart(2,'0');
    return this.text('有效至 ','Until ')+time;
  }
  private live(remainingMs:number):boolean{
    return Number.isSafeInteger(remainingMs)&&remainingMs>0&&remainingMs<=DAY_MS&&
      this.listedAt<=Date.now()&&this.listedAt+remainingMs>Date.now();
  }
  private scheduleRefresh():void{
    clearTimeout(this.refreshTimer);this.refreshTimer=-1;
    if(!this.options||!this.group)return;
    const durations=this.options.grants.map((g:DeskGrant)=>g.remainingMs)
      .concat(this.options.received.map((g:DeskReceived)=>g.remainingMs));
    if(!durations.length)return;
    const wait=Math.max(100,Math.min(...durations)+this.listedAt-Date.now());
    const ticket=this.revision;
    this.refreshTimer=setTimeout(()=>{
      if(this.valid(ticket)&&this.entryAllowed())this.loadOptions(true);
    },Math.min(wait,this.invitation?5000:30000));
  }
  private async loadOptions(quiet:boolean=false):Promise<void>{
    if(!this.entryAllowed())return;
    const ticket=++this.revision;
    clearTimeout(this.refreshTimer);this.refreshTimer=-1;
    if(!quiet){this.busy=true;this.issue='';}
    const request:DeskRequest={channelId:this.channelId};
    const sentAt=Date.now();
    try{
      const data=await this.api!.json<DeskOptions>('/desk-view/options','POST',request);
      if(!this.valid(ticket))return;
      if(!data||data.group!==this.group||!Array.isArray(data.computers)||!Array.isArray(data.members)||
        !Array.isArray(data.grants)||!Array.isArray(data.received))throw new Error('Invalid desktop list');
      this.listedAt=sentAt;
      data.grants=this.group?data.grants.filter((g:DeskGrant)=>this.live(g.remainingMs)):[];
      data.received=this.group?data.received.filter((g:DeskReceived)=>this.live(g.remainingMs)):[];
      const initial=!this.options;
      this.options=data;
      const online=this.online();
      if(!online.some((c:DeskComputer)=>c.installationId===this.installationId))this.installationId=initial&&online.length===1?online[0].installationId:'';
      if(!this.people().some((p:DeskPerson)=>p.id===this.memberId))this.memberId='';
      if(this.invitation&&!data.grants.some((g:DeskGrant)=>g.id===this.invitation?.id&&!g.active))this.clearInvite();
      this.scheduleRefresh();
      const auto=this.autoEntry&&this.firstList&&online.length===1;
      this.firstList=false;
      if(auto){this.busy=false;await this.connect(online[0].installationId);}
    }catch(e){
      if(ticket!==this.revision||!this.mounted)return;
      const status=(e as ApiFailure).status;
      if(status===401||status===403||status===404||status===410){
        this.options=undefined;this.code='';this.clearInvite();
        this.failure(ticket,e as Error);
      }else this.issue=this.text('暂时无法刷新电脑列表，请检查网络后重试。','Could not update the list. Check your connection and refresh.');
    }finally{if(ticket===this.revision)this.busy=false;}
  }
  private alreadyShared():boolean{
    return this.options?.grants.some((g:DeskGrant)=>g.memberId===this.memberId&&
      g.installationId===this.installationId&&this.live(g.remainingMs))===true;
  }
  private canInvite():boolean{
    return !!this.options?.group&&this.group&&!this.invitation&&!this.alreadyShared()&&
      this.online().some((c:DeskComputer)=>c.installationId===this.installationId)&&
      this.people().some((p:DeskPerson)=>p.id===this.memberId)&&
      /^[0-9]{1,4}$/.test(this.minutes)&&Number(this.minutes)>=1&&Number(this.minutes)<=1440;
  }
  private async invite():Promise<void>{
    if(!this.entryAllowed()||!this.canInvite())return;
    const ticket=++this.revision;
    const request:DeskRequest={channelId:this.channelId,installationId:this.installationId,memberId:this.memberId,minutes:Number(this.minutes)};
    this.busy=true;this.issue='';
    const sentAt=Date.now();
    try{
      const result=await this.api!.json<DeskInvite>('/desk-view/invite','POST',request);
      if(!this.valid(ticket))return;
      if(!result||!result.id||typeof result.code!=='string'||!/^\d{4}$/.test(result.code)||
        !Number.isSafeInteger(result.remainingMs)||result.remainingMs<1||result.remainingMs>DAY_MS)throw new Error('Invalid invitation');
      // Keep revoke available even if the follow-up list request fails.
      const grant:DeskGrant={id:result.id,memberId:this.memberId,installationId:this.installationId,expires:result.expires,
        remainingMs:sentAt+result.remainingMs-this.listedAt,active:false};
      this.options!.grants=[grant].concat(this.options!.grants);
      this.showInvite(result,sentAt+result.remainingMs);
      this.busy=false;
      await this.loadOptions(true);
    }catch(e){this.failure(ticket,e as Error);}
  }
  private async revoke(grantId:string):Promise<void>{
    if(!this.entryAllowed()||!this.group||!this.options?.grants.some((g:DeskGrant)=>g.id===grantId))return;
    const ticket=++this.revision;
    const request:DeskRequest={channelId:this.channelId,grantId:grantId};
    this.busy=true;this.issue='';
    try{
      const response=await this.api!.json<Ok>('/desk-view/revoke','POST',request);
      if(response?.ok!==true)throw new Error('Unconfirmed revocation');
      if(!this.valid(ticket))return;
      this.options!.grants=this.options!.grants.filter((g:DeskGrant)=>g.id!==grantId);
      if(this.invitation?.id===grantId)this.clearInvite();
      this.busy=false;
      await this.loadOptions(true);
    }catch(e){
      if(!this.mounted||ticket!==this.revision)return;
      if((e as ApiFailure).status===401)this.failure(ticket,e as Error);
      else{
        this.busy=false;this.issue=this.text('撤销结果未确认，请刷新并核对授权列表。','Revocation unconfirmed. Refresh and check your access list.');
        this.loadOptions(true);
      }
    }
  }
  private async connect(installationId:string):Promise<void>{
    if(!this.entryAllowed()||!installationId||!this.online().some((c:DeskComputer)=>c.installationId===installationId))return;
    const request:DeskRequest={channelId:this.channelId,installationId:installationId};
    await this.openViewer('/desk-view/connect',request,this.computerName(installationId));
  }
  private async resume(grantId:string):Promise<void>{
    if(!this.entryAllowed()||!this.group||!grantId)return;
    const grant=this.options?.received.find((g:DeskReceived)=>g.id===grantId&&this.live(g.remainingMs));
    if(!grant)return;
    const request:DeskRequest={channelId:this.channelId,grantId:grantId};
    await this.openViewer('/desk-view/connect',request,grant.name);
  }
  private async redeem():Promise<void>{
    if(!this.entryAllowed()||!this.group||!this.options?.group||!/^\d{4}$/.test(this.code))return;
    const request:DeskRequest={channelId:this.channelId,code:this.code};
    await this.openViewer('/desk-view/redeem',request,this.text('共享桌面','Shared desktop'));
  }
  private failure(ticket:number,error:Error):void{
    if(!this.mounted||ticket!==this.revision)return;
    const status=(error as ApiFailure).status;
    const wasViewing=!!this.viewer;
    this.fail(ticket,this.pendingTap?
      this.text('连接已结束，最后一次点按结果未确认。请在电脑上核对。','Connection ended. Check the last tap on the computer.'):
      status===401?this.text('登录已过期，请重新登录。','Please sign in again.'):
      wasViewing&&(status===410||status===403||status===404||status===409)?
        this.text('电脑已断开或授权已结束，请刷新后查看。','The computer disconnected or access ended. Refresh to check.'):
      status===400||status===403||status===409||status===404||status===410?
        this.text('暂时无法连接，请确认电脑在线、授权仍有效。','Check that the computer is online and access is valid.'):
      status===429?this.text('操作过于频繁，请稍后再试。','Too many requests. Try again later.'):
      this.text('连接中断，请检查网络后重试。','Connection lost. Check your network and try again.'));
    if(status===401&&this.api?.origin===this.origin&&!this.api?.userId)this.onUnauthorized(error);
  }
  private wait(ticket:number,initial:boolean=false):void{
    clearTimeout(this.watchdog);
    this.watchdog=setTimeout(()=>{
      this.fail(ticket,this.text('未收到新画面，请确认电脑已联网并打开千机。','No new frames. Check that Qianji is open and the computer is online.'));
    },initial?16000:10000);
  }
  private expired(ticket:number):void{
    this.fail(ticket,this.pendingTap?this.text('连接到期，请在电脑核对最后一次点按。','Session expired. Check the last tap on the computer.'):
      this.text('本次连接已到期，请刷新后重新连接。','Session expired. Refresh to reconnect.'));
  }
  private updateTime(ticket:number):boolean{
    const left=Math.ceil((this.expiresAt-Date.now())/1000);
    if(left<=0||left>7*86400){this.expired(ticket);return false;}
    this.remaining=left>=3600?Math.floor(left/3600).toString()+this.text('时','h ')+Math.floor(left/60%60).toString()+this.text('分','m'):
      Math.floor(left/60).toString()+':'+(left%60).toString().padStart(2,'0');
    return true;
  }
  private async openViewer(path:string,request:DeskRequest,name:string):Promise<void>{
    const ticket=++this.revision;
    this.state='joining';this.screenName=name;this.code='';this.issue='';
    this.clearInvite();clearTimeout(this.refreshTimer);this.refreshTimer=-1;
    this.wait(ticket,true);
    try{
      const sentAt=Date.now();
      if(this.autoEntry)request.preview=true;
      const result=await this.api!.json<DesktopTicket>(path,'POST',request);
      if(!result||typeof result.viewer!=='string'||!result.viewer||result.viewer.length>512)throw new Error('Invalid ticket');
      if(!this.valid(ticket)){this.closeRemote(result.viewer);return;}
      this.viewer=result.viewer;
      this.staged=result.preview===true;this.expanded=!this.autoEntry;this.stage=0;
      if(this.autoEntry&&!this.staged){
        this.fail(ticket,this.text('请更新桌面服务后再连接。','Update the desktop service before connecting.'));return;
      }
      this.state='waiting';
      const duration=result.remainingMs;
      if(duration===undefined||!Number.isSafeInteger(duration)||duration<1||
        duration>(request.installationId?7*DAY_MS:DAY_MS))throw new Error('Invalid duration');
      this.expiresAt=sentAt+duration;
      if(!this.updateTime(ticket))return;
      this.expiration=setTimeout(()=>{this.expired(ticket);},Math.max(0,this.expiresAt-Date.now()));
      this.wait(ticket,true);
      await this.poll(ticket);
    }catch(e){
      if(!this.viewer&&(e as ApiFailure).status===409)
        this.fail(ticket,this.text('电脑离线或正在共享，请稍后重试。','The computer is offline or already sharing. Try again later.'));
      else if(path==='/desk-view/redeem'&&!this.viewer&&[400,403,404,410].includes((e as ApiFailure).status))
        this.fail(ticket,this.text('授权码无效或已使用，请在对应群聊中核对。','Invalid or used code. Check the code and group.'));
      else this.failure(ticket,e as Error);
    }
  }
  private setFull(full:boolean):void{
    if(!this.staged||!this.valid(this.revision)||!this.pixels||this.state!=='view'||this.expanded===full)return;
    this.stage++;this.expanded=full;this.tapsPaused=false;
    this.pan=undefined;this.pair=undefined;this.resetZoom();this.cancelGesture();this.clearText();
    this.tapHint='';this.tapReady=false;this.fresh=false;this.tapping=false;
    this.pendingTap=0;clearTimeout(this.responseTimer);this.responseTimer=-1;
    if(full)this.enableRotation(this.revision);
    else if(this.rotation){
      this.rotation.setPreferredOrientation(this.beforeRotation).catch(()=>{});this.rotation=undefined;
    }
  }
  private back():boolean{
    if(!this.mounted)return false;
    this.stop();this.onExit();return true;
  }
  private editChanged(value:string):void{
    if(!this.liveEdit||!this.expanded||!this.tapping||!this.field||!this.composing||this.leavingField)return;
    this.draft=value;
    clearTimeout(this.editTimer);
    this.editTimer=setTimeout(()=>{this.editTimer=-1;this.flushEdit();},36);
  }
  private finishEditing():void{
    if(!this.liveEdit||!this.field){this.clearText();return;}
    this.leavingField=true;clearTimeout(this.editTimer);this.editTimer=-1;this.flushEdit();
  }
  private flushEdit():void{
    if(!this.liveEdit||!this.field||!this.composing||!this.expanded||!this.tapping||this.pendingTap||this.editTimer!==-1)return;
    if(this.draft===this.acknowledged){if(this.leavingField)this.clearText();return;}
    if(!this.available())return;
    if(this.draft.length>160||/[\u0000-\u0009\u000b-\u001f\u007f-\u009f\u200b-\u200f\u2028-\u202e\u2060-\u206f\ufeff]/.test(this.draft)){
      this.clearText();this.hintExpires=Date.now()+2400;this.tapHint=this.text('这段文字无法输入','Unsupported text');return;
    }
    this.submitted=this.draft;
    this.sendTap(this.seq,this.field,undefined,true);
  }
  private cancelFocus():void{
    this.focusRound++;this.inputFocused=false;
    clearTimeout(this.focusTimer);this.focusTimer=-1;
  }
  private requestInputFocus():void{
    this.cancelFocus();
    const round=this.focusRound,ticket=this.revision;
    // ArkUI may still be attaching the conditional input during onAppear.
    // Wait until layout and stop on focus, cancellation or page change.
    const attempt=(n:number):void=>{
      if(!this.valid(ticket)||round!==this.focusRound||!this.composing||this.inputFocused||
        !this.tapping||!this.textEnabled||this.state!=='view'||!this.viewer||Date.now()>=this.expiresAt)return;
      try{this.getUIContext().getFocusController().requestFocus('deskInput');}catch(e){}
      if(n<3&&round===this.focusRound&&!this.inputFocused){
        this.focusTimer=setTimeout(()=>{attempt(n+1);},n===0?80:170);
      }
    };
    this.focusTimer=setTimeout(()=>{attempt(0);},32);
  }
  private clearText():void{
    this.cancelFocus();clearTimeout(this.editTimer);this.editTimer=-1;
    this.submitted='';this.acknowledged='';this.leavingField=false;
    this.field=undefined;this.focusSeq=0;this.draft='';this.composing=false;this.finger=undefined;
  }
  private viewOnlyLabel():string{
    if(this.viewReason==='admin')return this.text('请在电脑上正常启动千机，无需以管理员身份运行。','Open Qianji normally on the PC without administrator privileges.');
    if(this.viewReason==='session')return this.text('当前桌面以管理员权限运行。请保存工作后，注销并重新登录 Windows。','Save your work, then sign out of Windows and sign back in.');
    if(this.viewReason==='displays')return this.text('连接了多个显示器，暂时只能查看主屏幕。','Multiple displays connected. View only.');
    return this.text('这台电脑暂不支持点按。','Control is unavailable on this computer.');
  }
  private resetTap():void{
    this.cancelGesture();this.ownerPointer=false;this.direct=false;this.sentMode='';this.textEnabled=false;this.viewReason='';this.clearText();
    this.finger=undefined;this.canTap=false;this.tapReady=false;this.tapping=false;this.fresh=false;
    this.pendingTap=0;this.tapHint='';this.frameLate=false;
    clearTimeout(this.readyTimer);clearTimeout(this.staleTimer);clearTimeout(this.responseTimer);
    this.readyTimer=-1;this.staleTimer=-1;this.responseTimer=-1;
  }
  private layout(width:number,height:number):void{
    if(this.viewWidth!==width||this.viewHeight!==height){this.pan=undefined;this.pair=undefined;this.cancelGesture();this.resetZoom();}
    this.viewWidth=width;this.viewHeight=height;
  }
  private freshFrame(ticket:number,seq:number,age:number):void{
    if(!this.direct||!this.swiping||this.dragging)this.finger=undefined;
    this.fresh=false;this.frameLate=age>=3000;this.receivedAt=Date.now()-age;
    clearTimeout(this.readyTimer);clearTimeout(this.staleTimer);
    if(this.frameLate)return;
    if(this.direct){this.fresh=this.tapReady&&seq>this.lastSent;this.flushMove();this.flushEdit();}
    else this.readyTimer=setTimeout(()=>{
      if(this.valid(ticket)&&seq===this.seq&&this.seq>this.lastSent&&!this.frameLate&&this.tapReady)this.fresh=true;
    },90);
    this.staleTimer=setTimeout(()=>{
      if(this.valid(ticket)&&seq===this.seq){this.fresh=false;this.frameLate=true;this.finger=undefined;this.clearText();}
    },3000-age);
  }
  private feedback(frame:DesktopFrame):void{
    if(this.hintExpires&&this.hintExpires<=Date.now()){this.hintExpires=0;this.tapHint='';}
    this.adaptive=this.staged&&frame.adaptive===true;
    if(frame.canTap!==true){
      if(this.canTap||this.tapping||this.pendingTap)this.resetTap();
      this.viewReason=frame.viewReason||'';
      return;
    }
    if(this.staged)this.tapping=this.expanded&&frame.stage===this.stage&&frame.control===true;
    else if(!this.canTap)this.tapping=!this.tapsPaused;
    this.liveEdit=this.staged&&frame.liveEdit===true;
    if(this.tapReady===false&&frame.tapReady===true&&!this.pendingTap&&this.viewReason){
      this.tapHint='';this.hintExpires=0;
    }
    this.viewReason=frame.viewReason||'';
    this.canTap=true;
    this.textEnabled=frame.textInput===true;
    this.ownerPointer=frame.ownerPointer===true;
    this.direct=this.ownerPointer&&frame.directTouch===true;
    if(!this.textEnabled&&(this.composing))this.clearText();
    this.tapReady=frame.tapReady===true&&(!this.staged||this.tapping);
    if(!this.tapReady){
      if(this.sentMode!=='move'||(!this.pendingTap&&frame.seq!==this.seq))this.cancelGesture();
      if((this.field)&&!this.pendingTap&&frame.seq!==this.seq)this.clearText();
      this.fresh=false;
    }
    if(this.pendingTap&&frame.tapSeq===this.pendingTap&&
      (frame.tapResult==='done'||frame.tapResult==='blocked')){
      if(this.sentMode==='edit'){
        if(frame.tapResult==='done'&&frame.editable===true&&this.field&&this.tapping){
          this.focusSeq=this.pendingTap;this.acknowledged=this.submitted;
          if(this.leavingField&&this.acknowledged===this.draft)this.clearText();
        }else this.clearText();
      }
      if(this.viewReason!=='window'&&this.liveEdit&&this.direct&&this.sentMode==='click'&&frame.tapResult==='done'&&frame.editable===true&&this.textEnabled&&this.tapping&&this.sentPoint){
        this.field=this.sentPoint;this.focusSeq=this.pendingTap;this.composing=true;
      }
      if(frame.tapResult==='blocked')this.cancelGesture();
      this.pendingTap=0;clearTimeout(this.responseTimer);this.responseTimer=-1;
      this.hintExpires=Date.now()+3500;
      this.tapHint=frame.tapResult==='done'?(this.sentMode==='edit'?'':this.pointerResult()):
        frame.tapReason==='busy'?this.text('电脑正在执行其他操作，未点按。','Computer busy. Tap skipped.'):
        frame.tapReason==='delayed'?this.text('画面已过期，未点按。请等待新画面。','Stale frame. Wait for a new frame.'):
        frame.tapReason==='changed'?this.text('窗口或按钮已变化，未点按。','The window or button changed. Tap skipped.'):
        frame.tapReason==='target'?this.text('请在前台窗口选择普通按钮、链接或空白输入框。','Choose a button, link or empty field.'):
        this.text('未执行，请在电脑上处理。','Blocked. Handle this on the computer.');
    }
  }
  private pointerResult():string{return this.direct?'':this.text('已点按，请核对画面。','Tapped. Check the result.');}
  private flushMove():void{
    const move=this.queuedMove;
    if(!move||!this.available())return;
    this.queuedMove=undefined;
    if(this.tapping&&this.direct&&Date.now()-this.queuedAt<320&&!this.composing){
      this.lastMove=Date.now();this.sendTap(this.seq,move,{kind:'move'});
    }
  }
  private available():boolean{
    return this.valid(this.revision)&&!!this.viewer&&!!this.pixels&&this.state==='view'&&this.expanded&&this.canTap&&
      this.tapReady&&this.fresh&&this.seq>this.lastSent&&!this.pendingTap&&Date.now()>=this.receivedAt&&
      Date.now()-this.receivedAt<3000&&Date.now()<this.expiresAt;
  }
  private toggleTap():void{
    this.cancelGesture();
    if(this.tapping){
      this.clearText();this.tapsPaused=true;this.tapping=false;this.tapHint='';
      if(this.pendingTap)this.fail(this.revision,this.text('已停止分享。请在电脑核对最后一次操作。','Sharing stopped. Check the last action on the computer.'));
      return;
    }
    if(!this.valid(this.revision)||this.state!=='view'||!this.canTap||this.frameLate||!!this.pendingTap)return;
    this.tapsPaused=false;this.tapping=true;this.tapHint='';
  }
  private cancelGesture():void{
    this.finger=undefined;this.swiping=false;
    this.queuedMove=undefined;this.single=undefined;clearTimeout(this.singleTimer);
  }
  private locate(x:number,y:number):DesktopPoint|undefined{
    const w=this.viewWidth,h=this.viewHeight;
    return deskPoint((x-w/2-this.shiftX)/this.zoom+w/2,(y-h/2-this.shiftY)/this.zoom+h/2,w,h,this.imageWidth,this.imageHeight);
  }
  private resetZoom():void{
    this.zoom=1;this.shiftX=0;this.shiftY=0;
  }
  private placeZoom(z:number,left:number,top:number):void{
    const fit=Math.min(this.viewWidth/this.imageWidth,this.viewHeight/this.imageHeight);
    const w=this.imageWidth*fit*z,h=this.imageHeight*fit*z;
    // In portrait, even a magnified landscape frame can be shorter than the
    // display. Let the user reposition it in the available letterbox space.
    const mx=z<=1?0:Math.max(Math.abs(w-this.viewWidth)/2,Math.min(w,this.viewWidth)*.12);
    const my=z<=1?0:Math.max(Math.abs(h-this.viewHeight)/2,Math.min(h,this.viewHeight)*.12);
    this.shiftX=Math.min(mx,Math.max(-mx,left));
    this.shiftY=Math.min(my,Math.max(-my,top));
    this.zoom=z;
  }
  private panView(event:TouchEvent,p:TouchObject):boolean{
    if(event.type===TouchType.Down){
      this.pan=undefined;this.panning=false;
      if(this.zoom>1.001&&event.touches.length===1){
        this.pan={id:p.id,x:p.x,y:p.y,started:Date.now(),seq:this.seq};
        this.panX=this.shiftX;this.panY=this.shiftY;
      }
      return false;
    }
    const start=this.pan;
    if(!start||start.id!==p.id)return false;
    if(event.type===TouchType.Up)this.pan=undefined;
    const dx=p.x-start.x,dy=p.y-start.y;
    if(!this.panning&&Math.hypot(dx,dy)>=5){
      if(this.ownerPointer&&this.tapping&&this.tapReady&&Date.now()-start.started>=320){
        this.pan=undefined;return false;
      }
      this.panning=true;this.tapHint='';this.cancelGesture();
    }
    if(!this.panning)return false;
    this.placeZoom(this.zoom,this.panX+dx,this.panY+dy);
    return true;
  }
  private two(event:TouchEvent):void{
    this.pan=undefined;
    const a=event.touches[0],b=event.touches[1];
    const x=(a.x+b.x)/2,y=(a.y+b.y)/2,d=Math.hypot(a.x-b.x,a.y-b.y);
    const start=this.pair;
    if(!start){
      this.cancelGesture();
      if(d<5)return;
      this.pair={x:x,y:y,d:d,scale:this.zoom,left:this.shiftX,top:this.shiftY,kind:''};
      return;
    }
    const dx=x-start.x,dy=y-start.y;
    if(!start.kind){
      if(Math.abs(d-start.d)>10)start.kind='zoom';
      else if(Math.abs(dy)>10&&Math.abs(dy)>Math.abs(dx))start.kind='scroll';
      else if(Math.abs(dx)>10&&start.scale>1)start.kind='zoom';
    }
    if(start.kind!=='zoom')return;
    const z=Math.min(4,Math.max(1,start.scale*d/start.d));
    this.placeZoom(z,dx+start.left+(start.x-this.viewWidth/2-start.left)*(1-z/start.scale),
      dy+start.top+(start.y-this.viewHeight/2-start.top)*(1-z/start.scale));
  }
  private touch(event:TouchEvent):void{
    if(!this.expanded)return;
    if(this.composing&&event.type===TouchType.Down){
      // A completed edit must not consume the next desktop click. Never
      // redirect an unacknowledged revision to the new target.
      const settled=!this.pendingTap&&this.acknowledged===this.draft;
      this.finishEditing();
      if(!settled||this.composing)return;
    }
    if(this.composing||event.source!==SourceType.TouchScreen||event.type===TouchType.Cancel||
      event.touches.length>2||event.changedTouches.length===0){this.pan=undefined;this.pair=undefined;this.cancelGesture();return;}
    if(event.touches.length===2&&event.type!==TouchType.Up){
      if(this.hintExpires){this.tapHint='';this.hintExpires=0;}
      this.two(event);return;
    }
    if(this.pair){
      const pair=this.pair;this.pair=undefined;this.finger=undefined;
      const p=event.changedTouches[0];
      if(pair.kind==='scroll'&&this.ownerPointer&&this.tapping&&this.available()&&event.type===TouchType.Up){
        const q=event.touches.length===1?event.touches[0]:event.changedTouches[1];
        const dy=q?(p.y+q.y)/2-pair.y:0;
        const origin=this.locate(pair.x,pair.y);
        if(origin&&Math.abs(dy)>8)this.sendTap(this.seq,origin,{kind:'wheel',steps:Math.sign(dy)*Math.min(6,Math.max(1,Math.round(Math.abs(dy)/28)))});
      }
      return;
    }
    if(event.changedTouches.length===1&&this.panView(event,event.changedTouches[0]))return;
    if(event.type===TouchType.Down&&event.touches.length===1&&!this.pendingTap&&(!this.tapping||!this.tapReady||this.frameLate)){
      this.hintExpires=Date.now()+2600;
      this.tapHint=this.tapsPaused?this.text('操作已暂停','Control paused'):
        this.frameLate?this.text('等待新画面，请稍后再试。','Wait for the next frame.'):
        !this.canTap?this.viewOnlyLabel():
        this.viewReason==='waiting'||(this.staged&&!this.tapping)?this.text('正在同步电脑画面','Updating the display'):
        this.text('当前窗口受保护，切回普通应用后可继续操作。','Switch to a regular window to resume control.');
    }
    if(!this.tapping||event.changedTouches.length!==1){this.cancelGesture();return;}
    const p=event.changedTouches[0],point=this.locate(p.x,p.y);
    if(!point||event.touches.some((t:TouchObject)=>t.id!==p.id)){this.cancelGesture();return;}
    if(event.type===TouchType.Down){
      if(this.finger||event.touches.length!==1||!this.available()){this.cancelGesture();return;}
      this.swiping=false;this.dragging=false;
      this.finger={id:p.id,seq:this.seq,x:p.x,y:p.y,started:Date.now()};
      if(this.single)clearTimeout(this.singleTimer);
      return;
    }
    const down=this.finger;
    if(!down||down.id!==p.id||this.frameLate||Date.now()-down.started>1800){this.cancelGesture();return;}
    const age=Date.now()-down.started,dist=Math.hypot(p.x-down.x,p.y-down.y);
    const origin=this.locate(down.x,down.y);
    if(!origin){this.cancelGesture();return;}
    if(!this.ownerPointer){
      if(!this.available()||down.seq!==this.seq||age>450||dist>5||
        Math.hypot((point.x-origin.x)*this.imageWidth,(point.y-origin.y)*this.imageHeight)>4){this.cancelGesture();return;}
      if(event.type===TouchType.Up){this.finger=undefined;this.sendTap(down.seq,origin);}
      return;
    }
    if(!this.swiping&&dist>=6){this.swiping=true;this.dragging=age>=320;this.single=undefined;}
    if(this.swiping&&!this.dragging){
      if(event.type===TouchType.Up)this.finger=undefined;
      if(this.available()&&Date.now()-this.lastMove>=(this.adaptive?60:90)){
        this.lastMove=Date.now();this.queuedMove=undefined;this.sendTap(this.seq,point,{kind:'move'});
      }else if(this.sentMode==='move'&&this.sentPoint&&Math.hypot(this.sentPoint.x-point.x,this.sentPoint.y-point.y)>.001){
        this.queuedMove=point;this.queuedAt=Date.now();
      }
      return;
    }
    if(event.type!==TouchType.Up)return;
    this.finger=undefined;
    if(!this.available()||down.seq!==this.seq){this.cancelGesture();return;}
    if(this.swiping){
      if(dist>=6)this.sendTap(down.seq,origin,{kind:'drag',x:point.x,y:point.y});
      return;
    }
    if(age>=460){
      this.single=undefined;
      if(this.direct)this.sendTap(down.seq,origin,{kind:'right'});
      return;
    }
    if(!this.direct){this.sendTap(down.seq,origin);return;}
    const last=this.single;this.single=undefined;
    if(last&&Date.now()-last.started<460&&Math.hypot(last.x-p.x,last.y-p.y)<14){
      this.sendTap(down.seq,origin,{kind:'double'});return;
    }
    this.single=down;
    this.singleTimer=setTimeout(()=>{
      if(this.single!==down)return;
      this.single=undefined;
      if(this.tapping&&this.available()&&down.seq===this.seq)this.sendTap(down.seq,origin,{kind:'click'});
    },this.adaptive?155:200);
  }
  private async sendTap(seq:number,point:DesktopPoint,gesture?:PointerGesture,edit:boolean=false):Promise<void>{
    if(!this.expanded||!this.tapping||!this.available()||seq!==this.seq)return;
    const ticket=this.revision;
    const body:DesktopTap={viewer:this.viewer,seq:seq,x:point.x,y:point.y};
    if(edit){
      if(!this.liveEdit||!this.field||!this.focusSeq||!this.expanded||!this.composing)return;
      body.text=this.submitted;body.focusSeq=this.focusSeq;
    }else if(this.composing)return;
    this.sentPoint=point;
    this.sentMode=edit?'edit':'';
    if(!edit&&this.ownerPointer){
      const command:PointerGesture=gesture||{kind:'click'};
      body.pointer=command;this.sentMode=command.kind;
    }else if(gesture)return;
    this.pendingTap=seq;this.lastSent=seq;this.fresh=false;this.tapHint='';
    this.responseTimer=setTimeout(()=>{
      if(this.valid(ticket)&&this.pendingTap===seq)this.fail(ticket,this.text('点按结果未确认，已停止分享，请在电脑核对。','Tap result unknown. Sharing stopped. Check the computer.'));
    },8000);
    try{
      const receipt=await this.api!.json<Ok>('/desk-view/tap','POST',body);
      // A successful POST only means queued. Wait for the exact host receipt.
      if(receipt?.ok!==true)throw new Error('Tap receipt unavailable');
    }catch(e){
      if(ticket!==this.revision||!this.mounted||this.pendingTap!==seq)return;
      const status=(e as ApiFailure).status;
      if(edit)this.clearText();
      clearTimeout(this.responseTimer);this.responseTimer=-1;this.pendingTap=0;
      if(status===409||status===429){
        this.hintExpires=Date.now()+3500;
        this.tapHint=this.text('未执行，请核对新画面后再点。','Not executed. Check the new frame first.');
      }else if(status===403||status===401||status===410||status===404){
        this.failure(ticket,e as Error);
      }else{
        this.fail(ticket,this.text('点按结果未确认，已停止分享，请在电脑核对。','Tap result unknown. Sharing stopped. Check the computer.'));
      }
    }
  }
  private holding(frame:DesktopFrame):boolean{
    const hold=this.single||this.finger;
    return !!hold&&this.ownerPointer&&frame.ownerPointer===true&&frame.tapReady===true&&frame.canTap===true&&
      (!this.swiping||this.dragging)&&Date.now()-hold.started<1800&&!this.frameLate;
  }
  private async receive(ticket:number,frame:DesktopFrame,requested:number):Promise<void>{
    if(!frame||!Number.isSafeInteger(frame.seq)||frame.seq<this.seq||typeof frame.image!=='string')throw new Error('Invalid frame');
    // Keep the frame under the finger fixed during a short gesture. The
    // host must still validate its original sequence and both endpoints.
    if(this.holding(frame))return;
    this.feedback(frame);
    if(!frame.image&&frame.seq===0)return;
    if((this.direct||this.adaptive)&&frame.image===''&&this.pixels&&this.imageSeq>0&&frame.imageSeq===this.imageSeq){
      if(frame.seq!==this.seq){this.seq=frame.seq;this.freshFrame(ticket,this.seq,this.age(frame,requested));this.wait(ticket);}
      else this.flushMove();
      return;
    }
    if(!frame.image||frame.seq<=0||frame.image.length>2000000)throw new Error('Invalid preview');
    if(frame.seq===this.seq)return;
    const data=await new util.Base64Helper().decode(frame.image);
    if(!this.valid(ticket))return;
    if(data.length<4||data[0]!==255||data[1]!==216||data[2]!==255)throw new Error('Invalid JPEG');
    const source=image.createImageSource(data.buffer.slice(data.byteOffset,data.byteOffset+data.byteLength));
    try{
      const info=await source.getImageInfo(0);
      if(!this.valid(ticket))return;
      const w=info.size.width,h=info.size.height;
      if(!Number.isSafeInteger(w)||!Number.isSafeInteger(h)||w<1||h<1||Math.max(w,h)>1100||Math.min(w,h)>800)
        throw new Error('Invalid frame dimensions');
      const pixels=await source.createPixelMap({index:0,editable:false});
      if(!this.valid(ticket)||(this.staged&&frame.stage!==this.stage)||this.holding(frame)){pixels.release().catch(()=>{});return;}
      this.imageSeq=frame.imageSeq||0;
      const old=this.pixels;this.pixels=pixels;
      if(old)old.release().catch(()=>{});
      this.imageWidth=w;this.imageHeight=h;this.seq=frame.seq;
      this.state='view';
      if(this.canTap){
        this.freshFrame(ticket,frame.seq,this.age(frame,requested));
      }
      this.wait(ticket);
    }finally{source.release().catch(()=>{});}
  }
  private age(frame:DesktopFrame,requested:number):number{
    const age=frame.frameAgeMs;
    return age===undefined?0:(!Number.isSafeInteger(age)||age<0||requested>Date.now()?3000:age+Date.now()-requested);
  }
  private async poll(ticket:number):Promise<void>{
    if(!this.valid(ticket)||!this.viewer){if(ticket===this.revision)this.stop();return;}
    try{
      const request:DesktopTicket={viewer:this.viewer};
      if(this.staged){request.stage=this.stage;request.control=this.expanded;}
      if((this.direct||this.adaptive)&&this.imageSeq)request.imageSeq=this.imageSeq;
      const requested=Date.now();
      const frame=await this.api!.json<DesktopFrame>('/desk-view/frame','POST',request);
      if(this.valid(ticket)&&this.updateTime(ticket)&&(!this.staged||frame.stage===this.stage))await this.receive(ticket,frame,requested);
      if(this.valid(ticket)){
        const elapsed=Date.now()-requested;
        if(this.direct||this.staged){
          const pace=this.staged&&!this.expanded?190:this.adaptive?(this.pendingTap?40:65):this.pendingTap?55:85;
          this.timer=setTimeout(()=>{this.poll(ticket);},Math.max(5,pace-elapsed));
          return;
        }
        const interval=this.ownerPointer?480:1000;
        this.timer=setTimeout(()=>{this.poll(ticket);},elapsed<100?interval:Math.max(150,interval-elapsed));
      }else if(ticket===this.revision)this.stop();
    }catch(e){this.failure(ticket,e as Error);}
  }
  private paper():string{return this.dark?'#17263C':'#FFFFFF';}
  private panel():string{return this.dark?'#0D1729':'#F2F5FB';}
  private ink():string{return this.dark?'#F4F7FF':'#14233D';}
  private muted():string{return this.dark?'#BCCADF':'#51637C';}
  private link():string{return this.dark?'#A9CBFF':'#1459BA';}
  private tint():string{return this.dark?'#253B58':'#E9F1FF';}
  private danger():string{return this.dark?'#FFB8BC':'#AB2639';}
  private computerChoices():SelectOption[]{
    const rows:SelectOption[]=[];
    for(const c of this.online())rows.push({value:c.name});
    return rows;
  }
  private memberChoices():SelectOption[]{
    const rows:SelectOption[]=[];
    for(const p of this.people())rows.push({value:p.name});
    return rows;
  }
  private switchTab(sharing:boolean):void{
    if(this.busy||this.sharing===sharing)return;
    this.code='';this.issue='';this.clearInvite();this.sharing=sharing;
    this.loadOptions(true);
  }
  private disconnect():void{
    this.stop();this.issue='';this.loadOptions();
  }
  @Builder private heading(value:string){
    Text(value).fontWeight(FontWeight.Medium).fontSize(17).fontColor(this.ink()).width('100%')
  }
  @Builder private hint(value:string){
    Text(value).fontSize(14).lineHeight(21).fontColor(this.muted()).width('100%')
  }
  @Builder private device(name:string,subtitle:string,online:boolean,installationId:string,grantId:string){
    Row({space:12}){
      Stack(){
        SymbolGlyph($r('sys.symbol.desktop')).fontSize(21).fontColor([online?this.link():this.muted()])
      }.height(40).width(40).backgroundColor(this.tint()).borderRadius(13)
      Column({space:4}){
        Text(name).fontSize(16).fontColor(this.ink()).width('100%').wordBreak(WordBreak.BREAK_ALL)
        Text(subtitle).fontSize(13).fontColor(online?this.link():this.muted()).width('100%')
      }.layoutWeight(1)
      if(online){
        Button(this.text('连接','Connect')).fontSize(14).height(44).backgroundColor(this.tint()).fontColor(this.link()).borderRadius(14)
          .accessibilityText(this.text('连接 ','Connect to ')+name)
          .onClick(()=>{if(grantId)this.resume(grantId);else this.connect(installationId);})
      }
    }.width('100%').padding({top:4,bottom:4})
  }
  @Builder private myComputers(){
    Column({space:12}){
      this.heading(this.text('我的电脑','My computers'))
      if(this.options?.computers.length){
        ForEach(this.options!.computers,(c:DeskComputer)=>{
          this.device(c.name,c.online?this.text('在线','Online'):this.text('离线','Offline'),c.online,c.installationId,'')
        },(c:DeskComputer)=>c.installationId+'|'+c.name+'|'+c.online.toString())
      }
      if(!this.online().length){
        this.hint(this.text('在电脑上打开千机，登录同一账号后刷新。','Open Qianji on your computer, sign in with the same account and refresh.'))
      }else{
        this.hint(this.text('同账号直接连接。支持在普通窗口使用鼠标和键盘，切到后台自动断开。','Connect directly to ordinary windows. Switching apps disconnects you.'))
      }
    }.padding(16).width('100%').borderRadius(20).backgroundColor(this.paper())
  }
  @Builder private sharedComputers(){
    Column({space:12}){
      this.heading(this.text('群成员共享的桌面','Shared with me'))
      ForEach(this.options!.received,(g:DeskReceived)=>{
        this.device(g.name,this.expiry(g.remainingMs),true,'',g.id)
      },(g:DeskReceived)=>g.id+'|'+g.name+'|'+(this.listedAt+g.remainingMs).toString())
      this.hint(this.text('输入电脑主人私下给你的授权码。有效期内可在此重新连接。','Enter the code shared privately by the owner. Reconnect here until access expires.'))
      Row({space:10}){
        TextInput({text:this.code,placeholder:this.text('4 位授权码','4-digit code')})
          .type(InputType.NUMBER_PASSWORD).copyOption(CopyOptions.None).enableAutoFill(false).showPasswordIcon(false)
          .fontColor(this.ink()).fontSize(16).backgroundColor(this.panel()).borderRadius(14).placeholderColor(this.muted())
          .maxLength(4).height(48).layoutWeight(1).onChange((v:string)=>{this.code=v.replace(/[^0-9]/g,'').slice(0,4);})
          .onSubmit(()=>{this.redeem();})
        Button(this.text('连接','Connect')).fontSize(15).height(48).fontColor(Color.White)
          .backgroundColor('#235FC1').borderRadius(14).enabled(/^\d{4}$/.test(this.code)).onClick(()=>{this.redeem();})
      }.width('100%')
    }.padding(16).width('100%').borderRadius(20).backgroundColor(this.paper())
  }
  @Builder private inviteForm(){
    Column({space:14}){
      this.heading(this.text('授权给群成员','Share with a member'))
      if(!this.online().length){
        this.hint(this.text('请在电脑上用同一账号登录千机，再刷新选择电脑。','Sign in on a computer with this account, then refresh to select it.'))
      }else if(!this.people().length){
        this.hint(this.text('群里暂时没有其他可授权的成员。','No other people in this group can receive access yet.'))
      }else{
        Select(this.computerChoices()).value(this.installationId?this.computerName(this.installationId):this.text('选择我的电脑','Select a computer'))
          .width('100%').height(48).fontColor(this.ink()).backgroundColor(this.panel()).borderRadius(14)
          .accessibilityText(this.text('选择我的电脑','Select a computer')).onSelect((i:number)=>{this.installationId=this.online()[i]?.installationId||'';})
        Select(this.memberChoices()).value(this.memberId?this.personName(this.memberId):this.text('选择一位群成员','Select a member'))
          .width('100%').height(48).fontColor(this.ink()).backgroundColor(this.panel()).borderRadius(14)
          .accessibilityText(this.text('选择一位群成员','Select a member')).onSelect((i:number)=>{this.memberId=this.people()[i]?.id||'';})
        Row({space:8}){
          Text(this.text('授权时长','Duration')).fontSize(15).fontColor(this.ink()).layoutWeight(1)
          TextInput({text:this.minutes,placeholder:'1–1440'}).type(InputType.Number).maxLength(4).height(46).width(100)
            .textAlign(TextAlign.Center).fontColor(this.ink()).backgroundColor(this.panel()).placeholderColor(this.muted())
            .borderRadius(14).enableAutoFill(false).onChange((v:string)=>{this.minutes=v.replace(/[^0-9]/g,'').slice(0,4);})
          Text(this.text('分钟','min')).fontSize(15).fontColor(this.ink())
        }.width('100%')
        Text(this.text('可填 1–1440 分钟，从生成授权码时开始计时。','Enter 1–1440 minutes. Time starts when you create the code.'))
          .fontSize(13).lineHeight(19).width('100%').fontColor(Number(this.minutes)<1||Number(this.minutes)>1440?this.danger():this.muted())
        this.hint(this.text('对方可以查看主屏幕并点按。请先关闭敏感窗口，只把授权码私下告诉选中的成员。','They can see and tap the main screen. Close sensitive windows first. Share the code privately with this member only.'))
        if(this.alreadyShared()){
          this.hint(this.text('已为该成员授权。如需重新生成，请先撤销原授权。','This person already has access. Revoke it before creating another code.'))
        }
        Button(this.text('生成一次性授权码','Create one-time code')).width('100%').height(48)
          .fontSize(16).fontColor(Color.White).backgroundColor('#235FC1').borderRadius(14)
          .enabled(this.canInvite()).onClick(()=>{this.invite();})
      }
    }.padding(16).width('100%').borderRadius(20).backgroundColor(this.paper())
  }
  @Builder private invitationCard(){
    Column({space:12}){
      this.heading(this.text('一次性授权码','One-time code'))
      Text(this.personName(this.memberId)+' · '+this.computerName(this.installationId)).fontColor(this.ink()).fontSize(15)
        .width('100%').wordBreak(WordBreak.BREAK_ALL)
      Text(this.invitation!.code).fontSize(36).fontWeight(FontWeight.Bold).letterSpacing(8).fontColor(this.link())
        .textAlign(TextAlign.Center).copyOption(CopyOptions.None).width('100%').padding(14).borderRadius(16).backgroundColor(this.tint())
      this.hint(this.expiry(this.codeUntil-this.listedAt))
      this.hint(this.text('请私下告知指定成员，授权码不会发到群里。首次使用后，成员可在有效期内重新连接。','Share this code privately. It stays out of group chat. Once accepted, the member can reconnect until access expires.'))
      Button(this.text('收起授权码','Hide code')).width('100%').height(46).borderRadius(14)
        .backgroundColor(this.tint()).fontColor(this.link()).onClick(()=>{this.clearInvite();})
    }.padding(16).width('100%').borderRadius(20).backgroundColor(this.paper())
  }
  @Builder private grantList(){
    Column({space:14}){
      this.heading(this.text('我发出的授权','Access I granted'))
      ForEach(this.options!.grants,(g:DeskGrant)=>{
        Row({space:8}){
          Column({space:5}){
            Text(this.personName(g.memberId)+' · '+this.computerName(g.installationId)).fontSize(16).fontColor(this.ink())
              .width('100%').wordBreak(WordBreak.BREAK_ALL)
            Text(g.active?this.text('已接受','Accepted'):this.text('等待使用','Pending')).fontSize(13).fontColor(this.link()).width('100%')
            Text(this.expiry(g.remainingMs)).fontSize(13).fontColor(this.muted()).width('100%')
          }.layoutWeight(1)
          Button(this.text('撤销','Revoke')).height(44).fontSize(14).backgroundColor(this.panel()).fontColor(this.danger()).borderRadius(14)
            .accessibilityText(this.text('撤销授权 · ','Revoke access · ')+this.personName(g.memberId)).onClick(()=>{this.revoke(g.id);})
        }.width('100%')
      },(g:DeskGrant)=>g.id+'|'+g.active.toString()+'|'+this.personName(g.memberId)+'|'+this.computerName(g.installationId)+'|'+g.expires.toString())
    }.padding(16).width('100%').borderRadius(20).backgroundColor(this.paper())
  }
  @Builder private enterDesk(){
    Scroll(){
      Column({space:14}){
        if(this.options?.group){
          Row({space:4}){
            Button(this.text('连接电脑','Connect')).layoutWeight(1).height(44).fontSize(15).borderRadius(13)
              .backgroundColor(this.sharing?Color.Transparent:this.tint()).fontColor(this.sharing?this.muted():this.link())
              .onClick(()=>{this.switchTab(false);})
            Button(this.text('授权管理','Share access')).layoutWeight(1).height(44).fontSize(15).borderRadius(13)
              .backgroundColor(this.sharing?this.tint():Color.Transparent).fontColor(this.sharing?this.link():this.muted())
              .onClick(()=>{this.switchTab(true);})
          }.padding(4).backgroundColor(this.paper()).borderRadius(16).width('100%')
        }
        if(this.issue){Text(this.issue).fontSize(14).lineHeight(21).fontColor(this.danger()).width('100%')}
        if(this.options){
          if(this.sharing&&this.options?.group){
            if(this.invitation){this.invitationCard()}
            if(this.options!.grants.length){this.grantList()}
            if(!this.invitation){this.inviteForm()}
          }else{
            if(this.options?.group){this.sharedComputers()}
            this.myComputers()
          }
        }else if(this.busy){
          LoadingProgress().color(this.link()).width(36).height(36)
        }
      }.width('100%').constraintSize({maxWidth:540}).padding({left:16,right:16,top:8,bottom:24}).enabled(!this.busy)
    }.layoutWeight(1).width('100%').align(Alignment.Top)
  }
  @Builder private previewCard(){
    Column({space:10}){
      Image(this.pixels).width('100%').aspectRatio(this.imageHeight?this.imageWidth/this.imageHeight:1.7778)
        .objectFit(ImageFit.Contain).draggable(false).copyOption(CopyOptions.None).borderRadius(16).clip(true)
        .backgroundColor('#050A12').focusable(true).accessibilityText(this.text('放大桌面','Expand desktop'))
        .id('desktop-preview').onClick(()=>{this.setFull(true);})
      Row({space:8}){
        Row().width(7).height(7).borderRadius(4).backgroundColor(this.frameLate?'#DA9128':'#21AB80')
        Text(this.screenName).layoutWeight(1).fontSize(14).fontColor(this.ink()).fontWeight(FontWeight.Medium)
          .maxLines(1).textOverflow({overflow:TextOverflow.Ellipsis})
        if(this.frameLate){Text(this.text('更新中','Updating')).fontSize(13).fontColor(this.muted())}
        if(this.group||this.online().length>1){
          Button(this.group?this.text('电脑与授权','Devices & sharing'):this.text('其他电脑','Computers'))
            .fontSize(14).height(44).backgroundColor(Color.Transparent).fontColor(this.link()).onClick(()=>{this.disconnect();})
        }
      }.width('100%').padding({left:6,right:4})
    }.width('100%').padding({top:14,bottom:22})
  }
  @Builder private liveView(){
    Stack({alignContent:Alignment.TopEnd}){
      Stack(){
        Image(this.pixels).width('100%').height('100%').objectFit(ImageFit.Contain)
          .draggable(false).copyOption(CopyOptions.None).accessibilityText(this.text('电脑桌面','Desktop'))
          .scale({x:this.zoom,y:this.zoom}).translate({x:this.shiftX,y:this.shiftY})
          .onError(()=>{if(this.state==='view')this.fail(this.revision,this.text('无法显示桌面，预览已结束。','Cannot display the desktop. Preview stopped.'));})
      }.width('100%').height('100%').clip(true)
        .onAreaChange((_old:Area,area:Area)=>{this.layout(Number(area.width),Number(area.height));})
        .onTouch((e:TouchEvent)=>{this.touch(e);})
      if(this.tapHint&&!this.composing){
        Text(this.tapHint).fontSize(13).fontColor('#E2EBFF').backgroundColor('#DB172942')
          .padding(10).borderRadius(16).margin({top:14,right:12}).hitTestBehavior(HitTestMode.None)
      }
    }.width('100%').layoutWeight(1).backgroundColor('#050A12')
      .accessibilityDescription(this.tapping&&this.tapReady&&!this.frameLate?this.text('可控制','In control'):this.text('不可控制','Unavailable'))
    if(this.liveEdit&&this.textEnabled&&this.tapping&&this.composing&&this.field){
      TextArea({text:this.draft,placeholder:this.text('输入文字','Type here')})
        .id('deskInput').maxLength(160).enableAutoFill(false).height(48).width('100%')
        .fontColor('#FFFFFF').backgroundColor('#17263C').placeholderColor('#B8C9E7')
        .focusable(true).focusOnTouch(true).enableKeyboardOnFocus(true)
        .onAppear(()=>{this.requestInputFocus();})
        .onFocus(()=>{this.inputFocused=true;clearTimeout(this.focusTimer);this.focusTimer=-1;})
        .onBlur(()=>{this.cancelFocus();if(this.composing)this.finishEditing();})
        .onChange((value:string)=>{this.editChanged(value);})
    }
  }
  build(){
    Column(){
      if(this.pixels&&this.expanded){
        this.liveView()
      }else{
        if(!this.profileName||(this.state==='entry'&&!(this.autoEntry&&this.busy&&!this.options))){
          Row({space:8}){
            Button(){SymbolGlyph($r('sys.symbol.chevron_left')).fontSize(21).fontColor([this.link()])}
              .width(44).height(44).backgroundColor(Color.Transparent).accessibilityText(this.text('返回','Back'))
              .onClick(()=>{this.back();})
            Text(this.text('电脑','Computer')).fontSize(19).fontColor(this.ink()).fontWeight(FontWeight.Medium).layoutWeight(1)
            if(this.secure()&&this.state==='entry'){
              Button(this.text('刷新','Refresh')).fontColor(this.link()).backgroundColor(Color.Transparent)
                .height(44).fontSize(15).enabled(!this.busy).onClick(()=>{this.loadOptions();})
            }
          }.width('100%').padding({left:12,right:14,top:8,bottom:8})
        }
        if(this.state==='entry'&&!(this.autoEntry&&this.busy&&!this.options)){
          this.enterDesk()
        }else{
          Scroll(){
            Column(){
              if(this.profileName){
                AgentProfile({name:this.profileName,provider:this.profileProvider,portrait:this.profilePortrait,
                  subtitle:this.profileSubtitle,dark:this.dark,accent:this.profileAccent,language:this.language,section:'computer',
                  onBack:()=>{this.back();},onSelect:(key:string)=>{if(key!=='computer'){this.stop();this.onSection(key);}}
                })
              }
              if(this.pixels){
                this.previewCard()
              }else{
                Column({space:12}){
                  LoadingProgress().color(this.link()).width(30).height(30)
                  Text(this.text('正在连接电脑…','Connecting…')).fontSize(14).fontColor(this.muted())
                }.width('100%').aspectRatio(1.7778).justifyContent(FlexAlign.Center)
              }
            }.width('100%').constraintSize({maxWidth:660})
              .padding({left:20,right:20,top:12,bottom:24})
          }.width('100%').layoutWeight(1).align(Alignment.Top)
        }
      }
    }.width('100%').height('100%').backgroundColor(this.expanded?'#050A12':this.panel())
  }
}
