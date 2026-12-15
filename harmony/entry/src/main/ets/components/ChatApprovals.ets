import { AgentHandoff, ChatApprovalChange, ComputerTarget, HandoffChange, Person } from '../lib/Models';
import { handoffChange } from '../lib/SessionPolicy';
import { AgentAvatar } from './AgentAvatar';

// Only the server's effective chat setting applies. The workspace default can
// differ from it, and an owner's automatic approval never transfers to a guest.
export function canSetChatApproval(row:ComputerTarget):boolean {
  return row.isOwner===true && typeof row.autoApprove==='boolean' &&
    (row.rights.mcp===true || row.rights.execute===true) &&
    Number.isSafeInteger(row.grantVersion) && row.grantVersion>0 &&
    Number.isSafeInteger(row.approvalVersion ?? 0) && (row.approvalVersion ?? 0)>=0;
}

export function automaticInChat(row:ComputerTarget):boolean {
  return canSetChatApproval(row) && row.autoApprove===true;
}

export function chatApprovalLabel(rows:ComputerTarget[], language:string):string {
  const en=language==='en';
  const actions=rows.filter((row:ComputerTarget)=>row.rights.mcp||row.rights.execute);
  if(!actions.length)return en?'Approvals':'审批设置';
  const enabled=actions.filter((row:ComputerTarget)=>automaticInChat(row)).length;
  if(enabled===actions.length)return en?'Auto for my tasks':'本人任务自动审批';
  if(enabled)return (en?'Auto for my tasks ':'本人任务自动审批 ')+enabled.toString()+'/'+actions.length.toString();
  if(actions.some((row:ComputerTarget)=>row.isOwner!==false&&!canSetChatApproval(row)))
    return en?'Check status':'待核对';
  if(actions.every((row:ComputerTarget)=>row.isOwner===false))return en?'Owner reviews':'电脑主人确认';
  return en?'Ask each time':'每次询问';
}

// Never advertise a default or an aggregate as the active chat's approval mode.
export function activeApprovalLabel(row:ComputerTarget|undefined,fresh:boolean,chatOnly:boolean,language:string):string {
  const en=language==='en';
  if(chatOnly)return en?'Approvals':'审批设置';
  if(!fresh)return en?'Check status':'待核对';
  if(!row)return en?'Approvals':'查看审批';
  if(!row.online)return en?'Offline':'电脑离线';
  return chatApprovalLabel([row],language);
}

export function matchesChatApproval(row:ComputerTarget, body:ChatApprovalChange):boolean {
  return canSetChatApproval(row) && row.workspaceId===body.workspaceId && row.agentId===body.agentId &&
    row.grantVersion===body.grantVersion && (row.approvalVersion ?? 0)===body.approvalVersion &&
    row.autoApprove===!body.enabled && body.confirmAutoApprove===body.enabled;
}

@Component
export struct ChatApprovals {
  @Link targets:ComputerTarget[];
  @Link avatars:Record<string,string>;
  @Prop loading:boolean=false;
  @Prop ready:boolean=false;
  @Prop busy:boolean=false;
  @Prop chatOnly:boolean=false;
  @Prop selectedAgent:string='';
  @Prop selectedWorkspace:string='';
  members:Person[]=[];
  channelId:string='';
  chatName:string='';
  isGroup:boolean=false;
  language:string='zh-CN';
  foreground:string='#17253B';
  surface:string='#DFFFFFFF';
  accent:string='#247BFF';
  onRefresh:()=>void=()=>{};
  onManage:()=>void=()=>{};
  onDecision:(change:ChatApprovalChange)=>void=()=>{};
  onHandoff:(change:HandoffChange)=>void=()=>{};
  private active:boolean=false;

  aboutToAppear():void{this.active=true;}
  aboutToDisappear():void{this.active=false;}
  private label(zh:string,en:string):string{return this.language==='en'?en:zh;}
  private dark():boolean{return this.foreground==='#F0F4FC';}
  private muted():string{return this.dark()?'#B7C6DC':'#50627E';}
  private link():string{return this.dark()?'#AFD1FF':'#1259AA';}
  private tint():string{return this.dark()?'#2A4261':'#EAF3FF';}
  private warning():string{return this.dark()?'#FFD395':'#8E4709';}
  private selected(row:ComputerTarget):boolean {
    return row.workspaceId===this.selectedWorkspace&&row.agentId===this.selectedAgent;
  }
  private ordered():ComputerTarget[] {
    if(!this.selectedWorkspace)return this.targets;
    return this.targets.filter((row:ComputerTarget)=>this.selected(row))
      .concat(this.targets.filter((row:ComputerTarget)=>!this.selected(row)));
  }
  private project(row:ComputerTarget):string {
    const name=!this.isGroup&&row.channelId===this.channelId?this.label('本次私信','This chat'):row.projectName;
    const duplicate=this.targets.some((other:ComputerTarget)=>other.workspaceId!==row.workspaceId &&
      other.deviceName===row.deviceName&&other.projectName===row.projectName&&other.workspaceName===row.workspaceName);
    return name+' / '+row.workspaceName+(duplicate?' · #'+row.workspaceId.slice(-6):'');
  }
  private allowed(row:ComputerTarget):string {
    if(row.rights.mcp&&row.rights.execute)return this.label('浏览器与软件、运行命令','Browser, apps and commands');
    if(row.rights.mcp)return this.label('浏览器与软件','Browser and apps');
    if(row.rights.execute)return this.label('运行命令','Commands');
    return this.label('仅文件权限','File access only');
  }
  private mode(row:ComputerTarget):string {
    if(!row.rights.mcp&&!row.rights.execute)return this.label('仅文件','Files only');
    return chatApprovalLabel([row],this.language);
  }
  private confirmationScope(row:ComputerTarget):string {
    return this.label('电脑  ','Computer  ')+row.deviceName+'\n'+this.label('项目  ','Project  ')+row.projectName+
      '\n'+this.label('文件夹  ','Folder  ')+row.workspaceName+'\n'+this.label('权限  ','Access  ')+this.allowed(row);
  }
  private confirm(row:ComputerTarget):void {
    if(!this.active||this.busy||this.loading||!this.ready||!canSetChatApproval(row))return;
    const enable=!row.autoApprove;
    const body:ChatApprovalChange={channelId:this.channelId,workspaceId:row.workspaceId,agentId:row.agentId,
      grantVersion:row.grantVersion,approvalVersion:row.approvalVersion ?? 0,enabled:enable,confirmAutoApprove:enable};
    const target=row.agentName+' · '+this.chatName+'\n\n'+this.confirmationScope(row);
    const risk=enable?
      this.label('你在此会话亲自发起的新任务，将在上述范围内直接执行，可能更改数据或操作已登录账号。发送文件、登录验证仍需本人确认。',
        'New tasks you send here can act without further prompts within this scope, including changing data or using signed-in accounts. Sending files and sign-in checks still require confirmation.'):
      this.label('之后的操作会每次询问。已自动批准但尚未执行的操作会取消，已执行的操作不会撤回。','Future actions will require confirmation. Unused automatic approvals will be cancelled. Completed actions cannot be undone.');
    this.getUIContext().showAlertDialog({
      title:enable?this.label('开启自动审批？','Enable auto-approval?'):this.label('恢复每次询问？','Ask before each action?'),
      message:target+'\n\n'+risk,
      primaryButton:{value:this.label('取消','Cancel'),action:()=>{}},
      secondaryButton:{value:enable?this.label('开启自动审批','Turn on auto-approval'):this.label('恢复每次询问','Ask each time'),action:()=>{
        if(this.active&&!this.busy&&!this.loading)this.onDecision(body);
      }}
    });
  }

  private confirmHandoff(row:ComputerTarget,edge:AgentHandoff,enabled:boolean,auto:boolean):void{
    if(!this.isGroup||!this.active||this.busy||this.loading||!this.ready)return;
    const change=handoffChange(this.channelId,row,edge,enabled,auto);
    if(!change)return;
    const source=edge.fromAgentName+' → '+row.agentName;
    const title=enabled?(auto?this.label('自动审批转交的任务？','Auto-approve these handoffs?'):
      this.label('允许转交任务？','Allow handoffs with review?')):this.label('关闭转交？','Disable handoffs?');
    const detail=enabled?(auto?
      this.label('双方都获授权的命令和软件操作将自动通过，可能更改文件或使用已登录账号。登录验证和发送文件仍需你确认。',
        'Handoffs in this direction may run permitted commands and use apps, including changing files or using signed-in accounts. Sign-in and sending files still require confirmation.'):
      this.label('允许沿此方向转交一次，仅使用已授权范围。命令和软件操作仍需你确认。',
        'Allow a single handoff in this direction within existing permissions. Review each command or app action.')):
      this.label('之后不会沿此方向转交电脑操作。','Future computer actions cannot be handed off in this direction.');
    this.getUIContext().showAlertDialog({title:title,message:source+' · '+this.chatName+'\n\n'+this.confirmationScope(row)+'\n\n'+detail,
      primaryButton:{value:this.label('取消','Cancel'),action:()=>{}},
      secondaryButton:{value:enabled?(auto?this.label('开启自动审批','Turn on auto-approval'):this.label('允许转交','Allow handoffs')):this.label('关闭转交','Disable handoffs'),action:()=>{
        if(this.active&&!this.loading&&!this.busy&&this.ready)this.onHandoff(change);
      }}});
  }
  @Builder private handoff(row:ComputerTarget,edge:AgentHandoff){
    Column({space:8}){
      Text(edge.fromAgentName+' → '+row.agentName).fontSize(15).fontWeight(FontWeight.Medium)
        .fontColor(this.foreground).width('100%').wordBreak(WordBreak.BREAK_ALL)
      Text(!edge.enabled?this.label('未允许转交','Handoffs off'):
        edge.autoApprove?this.label('转交后自动审批','Handoffs auto-approved'):this.label('转交后逐次确认','Review each handoff'))
        .fontSize(13).fontColor(edge.autoApprove?this.warning():this.muted()).width('100%')
      if(edge.enabled&&!edge.canAutoApprove){
        Text(this.label('两位智能体都开启本群自动审批后，可另行确认转交自动审批。',
          'Both agents must have auto-approval in this group before you can allow it for handoffs.'))
          .fontSize(13).lineHeight(20).fontColor(this.muted()).width('100%')
      }
      Row({space:6}){
        Button(edge.enabled?this.label('关闭转交','Disable'):this.label('允许转交','Allow handoffs'))
          .height(44).layoutWeight(1).fontSize(14).fontColor(this.link()).backgroundColor(this.surface).borderRadius(12)
          .onClick(()=>{this.confirmHandoff(row,edge,!edge.enabled,false);})
        if(edge.enabled&&(edge.canAutoApprove||edge.autoApprove)){
          Button(edge.autoApprove?this.label('逐次确认','Review each'):this.label('自动审批','Auto-approve'))
            .height(44).layoutWeight(1).fontSize(14).fontColor(this.link()).backgroundColor(this.surface).borderRadius(12)
            .onClick(()=>{this.confirmHandoff(row,edge,true,!edge.autoApprove);})
        }
      }.width('100%').enabled(!this.busy&&!this.loading)
    }.width('100%').padding(12).borderRadius(14).backgroundColor(this.tint())
  }
  @Builder private intro(){
    Column({space:9}){
      Row({space:8}){
        SymbolGlyph($r('sys.symbol.checkmark_shield')).fontSize(21).fontColor([this.link()])
        Text(this.isGroup?this.label('本群 · 仅限你发起的新任务','This group · Your new tasks only'):
          this.label('本次私信 · 仅限你发起的新任务','This chat · Your new tasks only'))
          .fontColor(this.foreground).fontSize(16).fontWeight(FontWeight.Medium).layoutWeight(1)
      }.width('100%')
      Text(this.label('私信和群聊分别设置。已发出的任务沿用原方式，可在「待审批」中处理。','Each chat is separate. Earlier tasks keep their settings. Check Approvals for requests.'))
        .fontSize(13).lineHeight(20).fontColor(this.muted()).width('100%')
      if(this.isGroup){
        Text(this.label('转交由接收方单独设置。同一电脑和文件夹内最多转交一次。','Configure handoffs for each receiving agent. One transfer within the same computer and folder.'))
          .fontSize(13).lineHeight(20).fontColor(this.muted()).width('100%')
      }
      if(this.chatOnly){
        Text(this.label('当前为仅讨论，设置审批方式不会让智能体操作电脑。','Chat only is active. Changing approvals will not enable computer actions.'))
          .fontSize(13).lineHeight(20).fontColor(this.link()).width('100%')
      }
    }.width('100%').padding(16).alignItems(HorizontalAlign.Start).backgroundColor(this.surface).borderRadius(18)
  }
  @Builder private card(row:ComputerTarget){
    Column({space:10}){
      Row({space:10}){
        AgentAvatar({name:row.agentName,provider:this.members.find((m:Person)=>m.id===row.agentId)?.provider||'',
          portrait:this.avatars[row.agentId]||'',dark:this.dark(),accent:this.accent,diameter:36})
        Column({space:2}){
          Text(row.agentName).fontSize(17).fontWeight(FontWeight.Bold).fontColor(this.foreground).width('100%').wordBreak(WordBreak.BREAK_ALL)
          if(this.selected(row)){
            Text(this.label('当前执行目标','Current target')).fontSize(12).fontColor(this.link()).width('100%')
          }
        }.layoutWeight(1).alignItems(HorizontalAlign.Start)
        Text(this.mode(row)).fontSize(12).fontWeight(FontWeight.Medium)
          .fontColor(automaticInChat(row)?this.warning():this.link())
          .padding({left:9,right:9,top:5,bottom:5}).borderRadius(12)
          .backgroundColor(automaticInChat(row)?(this.dark()?'#53391B':'#FFF1DA'):this.tint())
      }.width('100%')
      Row({space:8}){
        SymbolGlyph($r('sys.symbol.desktop')).fontSize(16).fontColor([this.muted()])
        Text(row.deviceName).fontColor(this.foreground).fontSize(14).layoutWeight(1).wordBreak(WordBreak.BREAK_ALL)
        Text(row.online?this.label('在线','Online'):this.label('离线','Offline')).fontSize(12)
          .fontColor(row.online?(this.dark()?'#83E1C4':'#086846'):this.muted())
      }.width('100%')
      Row({space:8}){
        SymbolGlyph($r('sys.symbol.folder')).fontSize(16).fontColor([this.muted()])
        Text(this.project(row)).fontColor(this.foreground).fontSize(14).layoutWeight(1).wordBreak(WordBreak.BREAK_ALL)
      }.width('100%')
      if(canSetChatApproval(row)){
        Text(this.label('适用操作 · ','Applies to · ')+this.allowed(row)).fontColor(this.muted()).fontSize(13).width('100%')
        Button(automaticInChat(row)?this.label('恢复每次询问','Ask each time'):this.label('开启自动审批','Enable auto-approval'))
          .fontSize(15).fontWeight(FontWeight.Medium).fontColor(this.link()).backgroundColor(this.tint())
          .width('100%').height(44).borderRadius(13).enabled(!this.busy&&!this.loading)
          .onClick(()=>{this.confirm(row);})
      }else if(row.isOwner===false){
        Text(this.label('这台电脑属于其他成员，你的操作仍由电脑所有人确认。','This computer belongs to another member. Its owner reviews your actions.'))
          .fontSize(13).lineHeight(20).fontColor(this.muted()).width('100%')
      }else if(!row.rights.mcp&&!row.rights.execute){
        Text(this.label('尚未授权软件或命令，无法开启自动审批。','App or command access must be granted first.'))
          .fontSize(13).lineHeight(20).fontColor(this.muted()).width('100%')
      }else{
        Text(this.label('暂时无法核对审批方式，请稍后刷新。','Could not verify approvals. Try refreshing shortly.'))
          .fontSize(13).lineHeight(20).fontColor(this.muted()).width('100%')
      }
      if(this.isGroup&&row.isOwner&&(row.handoffs?.length||0)>0){
        Divider().strokeWidth(0.5).color(this.tint())
        Text(this.label('接收任务转交','Incoming handoffs')).fontColor(this.foreground).fontSize(15).fontWeight(FontWeight.Medium).width('100%')
        ForEach(row.handoffs||[],(edge:AgentHandoff)=>{this.handoff(row,edge)},(edge:AgentHandoff)=>JSON.stringify(edge))
      }
    }.width('100%').padding(16).alignItems(HorizontalAlign.Start).backgroundColor(this.surface).borderRadius(18)
      .border({width:1,color:this.selected(row)?this.accent:Color.Transparent,radius:18})
  }
  build(){
    Column({space:12}){
      this.intro()
      Row({space:8}){
        Text(this.label('电脑、文件夹与智能体','Computers, folders and agents'))
          .fontSize(14).fontWeight(FontWeight.Medium).fontColor(this.muted()).layoutWeight(1)
        Button(this.label('刷新','Refresh')).fontSize(14).height(44).fontColor(this.link()).backgroundColor(Color.Transparent)
          .enabled(!this.busy&&!this.loading).onClick(()=>{this.onRefresh();})
      }.width('100%').padding({left:5})
      if(this.loading){
        LoadingProgress().width(32).height(32).color(this.link()).margin({top:12})
      }else if(!this.ready||!this.targets.length){
        Text(!this.ready?this.label('无法核对审批方式。请检查网络后刷新。','Cannot check approvals. Verify your connection and refresh.'):
          this.label('本会话还没有已授权的电脑。请在电脑上添加项目文件夹，并为智能体授权。','No authorized computer for this chat. Add a project folder and grant the agent access on your computer.'))
          .fontSize(14).lineHeight(22).fontColor(this.muted()).width('100%').padding(16).backgroundColor(this.surface).borderRadius(18)
      }else{
        ForEach(this.ordered(),(row:ComputerTarget)=>{this.card(row)},
          (row:ComputerTarget)=>JSON.stringify(row)+'|'+this.selected(row).toString())
        Text(this.label('发送文件和登录验证仍需本人确认。重新授权后，请重新核对审批方式。',
          'File sending and sign-in checks still need your confirmation. Check these settings again after access changes.'))
          .fontSize(13).lineHeight(20).fontColor(this.muted()).width('100%').padding({left:5,right:5})
      }
      Button(this.label('查看电脑与文件夹权限','Review computer and folder access'))
        .fontSize(14).height(46).width('100%').fontColor(this.link()).backgroundColor(this.surface).borderRadius(14)
        .enabled(!this.busy&&!this.loading).onClick(()=>{this.onManage();})
    }.width('100%')
  }
}
