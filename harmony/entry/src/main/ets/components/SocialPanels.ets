import { scanBarcode, scanCore } from '@kit.ScanKit';
import { common } from '@kit.AbilityKit';
import { BusinessError } from '@kit.BasicServicesKit';
import { util } from '@kit.ArkTS';
import { NativeApi } from '../lib/Api';
import { LocalStore } from '../lib/LocalStore';
import { Person, SocialState, FriendLookup, FriendCode, FriendQuery, FriendTarget, FriendAction, FriendRequest, Ok, CommandWorkspace, Commander, CommanderBody } from '../lib/Models';

@Component
export struct NativeFriends {
  @Prop page:string='contacts';
  onNavigate:(page:string)=>void=()=>{};

  api: NativeApi = new NativeApi(new LocalStore());
  language: string = 'zh-CN';
  foreground: string = '#17253B';
  surface: string = '#DFFFFFFF';
  accent: string = '#247BFF';
  onChanged: () => Promise<void> = async () => {};
  onDirect: (id: string) => Promise<void> = async (_id: string) => {};
  @State private social: SocialState = { account: '', friends: [], incoming: [], outgoing: [] };
  @State private query: string = '';
  @State private found: FriendLookup | undefined = undefined;
  @State private code: FriendCode | undefined = undefined;
  @State private busy: boolean = false;
  @State private error: string = '';
  @State private confirmRemove: string = '';
  @State private portraits: Record<string,string> = {};
  private portraitSources: Record<string,string> = {};
  private active: boolean = false;
  private timer: number = -1;
  private label(zh: string, en: string): string { return this.language === 'en' ? en : zh; }
  private async load(): Promise<void> {
    const result = await this.api.json<SocialState>('/social');
    if (this.active) {
      this.social = result;
      for (const person of result.friends.concat(result.incoming.map((request:FriendRequest)=>request.person)).concat(result.outgoing.map((request:FriendRequest)=>request.person))) await this.photo(person);
    }
  }
  private async photo(person:Person):Promise<void> {
    if(!person.avatarUrl||!/^\/api\/avatars\/[a-f0-9-]{36}$/.test(person.avatarUrl)||this.portraitSources[person.id]===person.avatarUrl)return;
    try {const bytes=new Uint8Array(await this.api.binary(person.avatarUrl.slice(4)));if(!this.active)return;const data='data:image/'+(bytes[0]===137?'png':bytes[0]===255?'jpeg':'webp')+';base64,'+new util.Base64Helper().encodeToStringSync(bytes);const next:Record<string,string>={};for(const id of Object.keys(this.portraits))next[id]=this.portraits[id];next[person.id]=data;this.portraits=next;this.portraitSources[person.id]=person.avatarUrl;}catch(_error){}
  }
  private async act(job: () => Promise<void>): Promise<void> {
    if (this.busy) return;
    this.busy = true; this.error = '';
    try { await job(); if (this.active) { await this.load(); await this.onChanged(); } }
    catch (error) { if (this.active) this.error = (error as Error).message; }
    finally { if (this.active) this.busy = false; }
  }
  aboutToAppear(): void {
    this.active = true;
    this.act(async () => {});
    this.timer = setInterval(() => { if (!this.busy) this.load().catch((error: Error) => { if(this.active) this.error=error.message; }); }, 5000);
  }
  aboutToDisappear(): void { this.active = false; if (this.timer >= 0) clearInterval(this.timer); }
  private async lookup(): Promise<void> {
    this.found = undefined;
    const body: FriendQuery = { query: this.query.trim() };
    const result = await this.api.json<FriendLookup>('/friends/lookup', 'POST', body);
    if (this.active) {this.found = result;await this.photo(result.person);}
  }
  private async scan(): Promise<void> {
    try {
      const result = await scanBarcode.startScanForResult(this.getUIContext().getHostContext() as common.UIAbilityContext, {scanTypes:[scanCore.ScanType.QR_CODE]});
      if (!this.active) return;
      if (!/^tb-friend:v1:[A-Za-z0-9_-]{32}$/.test(result.originalValue)) throw new Error(this.label('这不是千机好友码','This is not a Qianji friend code'));
      this.query = result.originalValue;
      await this.lookup();
    } catch (error) { if ((error as BusinessError).code !== 1000500002) throw error as Error; }
  }
  private async requestAction(request: FriendRequest, action: string): Promise<void> {
    const body: FriendAction = { action };
    await this.api.json<Ok>('/friends/requests/' + request.id, 'PATCH', body);
    this.found = undefined;
  }
  @Builder private button(zh: string, en: string, job: () => Promise<void>) {
    Button(this.label(zh,en)).fontSize(14).constraintSize({minHeight:44,maxWidth:'100%'}).enabled(!this.busy).backgroundColor(this.accent).onClick(() => { this.act(job); })
  }
  @Builder private person(person: Person) {
    Row({space:12}) {
      if(this.portraits[person.id]){Image(this.portraits[person.id]).width(40).height(40).objectFit(ImageFit.Cover).borderRadius(20)}else{Text(person.name.slice(0,1)).fontColor(this.accent).fontSize(20).width(40).height(40).textAlign(TextAlign.Center).backgroundColor('#20247BFF').borderRadius(20)}
      Column({space:4}) { Text(person.name).fontColor(this.foreground).fontWeight(FontWeight.Bold).wordBreak(WordBreak.BREAK_ALL); Text(person.account || '').fontSize(12).fontColor(this.foreground==='#F0F4FC'?'#B5C4DB':'#53667E') }.alignItems(HorizontalAlign.Start).layoutWeight(1)
    }.width('100%')
  }
  @Builder private row(zh:string,en:string,page:string) {
    Row(){Text(this.label(zh,en)).fontSize(16).fontColor(this.foreground).layoutWeight(1);Text('›').fontSize(22).fontColor(this.foreground==='#F0F4FC'?'#B5C4DB':'#53667E')}.width('100%').padding(18).backgroundColor(this.surface).borderRadius(16).onClick(()=>{this.onNavigate(page);})
  }
  build() {
    Column({space:12}) {
      if(this.error){Text(this.error).fontColor(this.foreground==='#F0F4FC'?'#FFA8AE':'#AE2943').fontSize(13).width('100%').textAlign(TextAlign.Start)}
      if(this.page==='contacts'){
        this.row('添加好友','Add friends','add')
        this.row('我的好友码','My friend code','code')
        this.row('好友申请','Friend requests','requests')
        Text(this.label('我的好友','FRIENDS')).fontSize(13).fontColor(this.foreground==='#F0F4FC'?'#B5C4DB':'#53667E').width('100%').textAlign(TextAlign.Start).margin({top:16,bottom:4})
        if(!this.social.friends.length){Text(this.label('还没有好友，添加后就能私信和邀请进群。','Add a friend to start messaging and invite them to a project.')).fontSize(14).lineHeight(22).fontColor(this.foreground==='#F0F4FC'?'#B5C4DB':'#53667E').width('100%').textAlign(TextAlign.Start).padding(18)}
        ForEach(this.social.friends,(person:Person)=>{
          Column({space:12}){this.person(person);Flex({wrap:FlexWrap.Wrap,justifyContent:FlexAlign.SpaceBetween}){this.button('发私信','Message',()=>this.onDirect(person.id));Button(this.label('移除','Remove')).fontColor(this.foreground==='#F0F4FC'?'#FFA8AE':'#AE2943').backgroundColor(Color.Transparent).enabled(!this.busy).onClick(()=>{this.getUIContext().showAlertDialog({title:this.label('移除好友？','Remove friend?'),message:this.label('保留共同项目群和历史消息。','Shared groups and history remain.'),primaryButton:{value:this.label('取消','Cancel'),action:()=>{}},secondaryButton:{value:this.label('移除','Remove'),action:()=>{this.act(async()=>{await this.api.json<Ok>('/friends/'+person.id,'DELETE');});}}});})}}.width('100%').padding(16).alignItems(HorizontalAlign.Start).backgroundColor(this.surface).borderRadius(18)
        },(person:Person)=>person.id)
      }else if(this.page==='add'){
        Text(this.label('输入账号、邮箱或好友码，也可以扫描对方的好友码。','Find your people by account or QR code.')).fontSize(14).fontColor(this.foreground==='#F0F4FC'?'#B5C4DB':'#53667E').width('100%').textAlign(TextAlign.Start)
        TextInput({placeholder:this.label('账号、邮箱或好友码','Account, email or friend code'),text:this.query}).fontColor(this.foreground).placeholderColor(this.foreground==='#F0F4FC'?'#B5C4DB':'#53667E').backgroundColor(this.surface).height(48).borderRadius(12).maxLength(300).onChange((value:string)=>{this.query=value;this.found=undefined;})
        Flex({wrap:FlexWrap.Wrap,justifyContent:FlexAlign.SpaceBetween}){this.button('查找','Find',()=>this.lookup());this.button('扫一扫','Scan QR',()=>this.scan());}.width('100%')
        if(this.found){Column({space:16}){this.person(this.found.person);if(this.found.friend){this.button('发私信','Message',()=>this.onDirect(this.found!.person.id))}else if(this.found.pending){Text(this.label('好友申请待处理','Friend request pending')).fontColor(this.foreground==='#F0F4FC'?'#B5C4DB':'#53667E')}else{this.button('发送好友申请','Send request',async()=>{const body:FriendTarget={userId:this.found!.person.id};await this.api.json<Ok>('/friends/requests','POST',body);await this.lookup();})}}.padding(18).width('100%').alignItems(HorizontalAlign.Start).backgroundColor(this.surface).borderRadius(18)}
      }else if(this.page==='code'){
        Column({space:20}){Text(this.label('让朋友扫一扫，添加你为好友。','Let a friend scan to add you.')).fontColor(this.foreground).fontSize(16);if(this.code){QRCode(this.code.content).width('100%').constraintSize({maxWidth:224,maxHeight:224}).aspectRatio(1).backgroundColor(Color.White).color(Color.Black);Text(this.label('有效期至 ','Expires ')+new Date(this.code.expires).toLocaleTimeString()).fontSize(12).fontColor(this.foreground==='#F0F4FC'?'#B5C4DB':'#53667E')}this.button('显示或刷新好友码','Show / refresh code',async()=>{const code=await this.api.json<FriendCode>('/friends/code','POST');if(this.active)this.code=code;})}.width('100%').padding(16).backgroundColor(this.surface).borderRadius(20)
        Button(this.label('好友码说明','About friend codes')).fontColor(this.accent).backgroundColor(Color.Transparent).onClick(()=>{this.getUIContext().showAlertDialog({title:this.label('好友码','Friend code'),message:this.label('好友码只用于添加联系人，不用于登录或电脑授权。','Friend codes add contacts only. They do not sign in or grant computer access.'),confirm:{value:this.label('知道了','Got it'),action:()=>{}}});})
      }else if(this.page==='requests'){
        if(!this.social.incoming.length&&!this.social.outgoing.length){Text(this.label('暂无好友申请','No friend requests')).fontSize(16).fontColor(this.foreground==='#F0F4FC'?'#B5C4DB':'#53667E').width('100%').textAlign(TextAlign.Start).padding(20)}
        ForEach(this.social.incoming,(request:FriendRequest)=>{Column({space:14}){this.person(request.person);Flex({wrap:FlexWrap.Wrap,justifyContent:FlexAlign.SpaceBetween}){this.button('接受','Accept',()=>this.requestAction(request,'accept'));this.button('拒绝','Decline',()=>this.requestAction(request,'reject'));}}.padding(18).width('100%').alignItems(HorizontalAlign.Start).backgroundColor(this.surface).borderRadius(18)},(request:FriendRequest)=>request.id)
        ForEach(this.social.outgoing,(request:FriendRequest)=>{Column({space:14}){this.person(request.person);this.button('撤销申请','Cancel request',()=>this.requestAction(request,'cancel'))}.padding(18).width('100%').alignItems(HorizontalAlign.Start).backgroundColor(this.surface).borderRadius(18)},(request:FriendRequest)=>request.id)
      }
    }.width('100%').alignItems(HorizontalAlign.Start)
  }
}

@Component
export struct NativeCommandPermissions {
  api: NativeApi = new NativeApi(new LocalStore());
  channelId: string = '';
  language: string = 'zh-CN';
  foreground: string = '#17253B';
  surface: string = '#DFFFFFFF';
  accent: string = '#247BFF';
  @State private workspaces: CommandWorkspace[] = [];
  @State private error: string = '';
  @State private busy: boolean = false;
  private active: boolean = false;
  private timer: number = -1;
  private label(zh:string,en:string):string { return this.language==='en'?en:zh; }
  private async load():Promise<void> { const items=await this.api.json<CommandWorkspace[]>('/channels/'+this.channelId+'/command-permissions');if(this.active)this.workspaces=items; }
  aboutToAppear():void {this.active=true;this.load().catch((e:Error)=>{if(this.active)this.error=e.message;});this.timer=setInterval(()=>{if(!this.busy)this.load().catch((e:Error)=>{if(this.active)this.error=e.message;});},5000);}
  aboutToDisappear():void {this.active=false;if(this.timer>=0)clearInterval(this.timer);}
  private async change(workspace:CommandWorkspace,member:Commander,allowed:boolean):Promise<void> {
    if(this.busy)return;
    this.busy=true;this.error='';
    try {const body:CommanderBody={memberId:member.id,allowed,version:member.version};const items=await this.api.json<CommandWorkspace[]>('/workspaces/'+workspace.id+'/commanders','PUT',body);if(this.active)this.workspaces=items;}
    catch(e){if(this.active){this.error=(e as Error).message;await this.load().catch(()=>{});}}
    finally{if(this.active)this.busy=false;}
  }
  build() {
    Column({space:16}) {
      Button(this.label('操作权限说明','About permissions')).fontColor(this.accent).backgroundColor(Color.Transparent).onClick(()=>{this.getUIContext().showAlertDialog({title:this.label('电脑操作权限','Computer permissions'),message:this.label('所有成员都能讨论和 @ 智能体。电脑所有人可以指定哪些成员能发起电脑操作，具体操作仍受智能体授权限制。','Everyone may discuss. Only the computer owner grants permission to initiate operations.'),confirm:{value:this.label('知道了','Got it'),action:()=>{}}});})
      if(this.error){Text(this.error).fontColor(this.foreground==='#F0F4FC'?'#FFA8AE':'#AE2943')}
      if(!this.workspaces.length){Text(this.label('此项目还没有连接电脑。请先在电脑上添加项目文件夹。','No workspace is linked to this project yet.')).fontColor(this.foreground)}
      ForEach(this.workspaces,(workspace:CommandWorkspace)=>{
        Column({space:14}) {
          Text(workspace.name+' · '+workspace.device_name).fontWeight(FontWeight.Bold).fontColor(this.foreground)
          Text(workspace.canManage?this.label('你拥有这台电脑，可以授权或撤销','You own this computer and can grant or revoke access.'):this.label('仅此电脑所有人可以更改','Only this computer’s owner can change permissions.')).fontSize(12).fontColor(this.foreground==='#F0F4FC'?'#B5C4DB':'#53667E')
          ForEach(workspace.members,(member:Commander)=>{
            Row({space:12}){Column({space:4}){Text(member.name).fontColor(this.foreground);Text(member.isOwner?this.label('电脑所有人','Computer owner'):member.allowed?this.label('允许发起电脑操作','May initiate computer operations'):this.label('仅参与讨论','Discussion only')).fontSize(12).fontColor(this.foreground==='#F0F4FC'?'#B5C4DB':'#53667E')}.layoutWeight(1).alignItems(HorizontalAlign.Start);Toggle({type:ToggleType.Switch,isOn:member.allowed}).enabled(workspace.canManage&&!member.isOwner&&!this.busy).onChange((allowed:boolean)=>{this.change(workspace,member,allowed);})}.width('100%')
          },(member:Commander)=>member.id)
        }.width('100%').padding(16).backgroundColor(this.surface).borderRadius(20).alignItems(HorizontalAlign.Start)
      },(workspace:CommandWorkspace)=>workspace.id)
    }.width('100%').alignItems(HorizontalAlign.Start)
  }
}
