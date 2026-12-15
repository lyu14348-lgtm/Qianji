import { NativeApi } from '../lib/Api';
import { LocalStore } from '../lib/LocalStore';
import { Channel } from '../lib/Models';
import {OperationSummary,operationLabel,operationTarget} from '../lib/OperationSummary';
import { AgentAvatar } from './AgentAvatar';
import { approvalExplanation } from '../lib/SessionPolicy';
interface Rights {read:boolean;write:boolean;execute:boolean;mcp?:boolean;autoApprove?:boolean;}
interface Grant {id:string;agent_id:string;name:string;version:number;state:string;rights:Rights;}
interface Agent {id:string;name:string;provider?:string;}
interface Workspace {id:string;channel_id:string;revoked:number;name:string;path:string;device_name:string;active:number;online:boolean;canManage:boolean;grants:Grant[];agents:Agent[];}
interface PendingGrant {id:string;workspace_id:string;agent_id:string;version:number;agent_name:string;workspace_name:string;device_name:string;path:string;rights:Rights;}
interface Operation {id:string;grant_id:string;kind:string;agent_name:string;workspace_name:string;device_name:string;summary:OperationSummary;approvalReason?:string;}
interface AccessNotice { key:string; type:string; status:string; workspace_id?:string; sender_id:string; resolved?:boolean; }
interface AccessNotices { items:AccessNotice[]; }
interface Pending {grants:PendingGrant[];operations:Operation[];}
interface Decision {decision:string;version?:number;confirmAutoApprove?:boolean;}
interface Ok {ok:boolean;autoApprove?:boolean;}
interface AccessBody {version:number;rights:Rights;}
@Component
export struct NativeComputerAccess {
  @Link avatars:Record<string,string>;
  api:NativeApi=new NativeApi(new LocalStore());
  channelId:string='';
  channels:Channel[]=[];
  approvalsOnly:boolean=false;
  softwareOnly:boolean=false;
  @Prop @Watch('changeNotice') noticeKey:string='';
  language:string='zh-CN';
  foreground:string='#17253B';
  surface:string='#DFFFFFFF';
  accent:string='#247BFF';
  onTop:()=>void=()=>{};
  onChange:()=>void=()=>{};
  @Link selected:string;
  @Link agent:string;
  @State private workspaces:Workspace[]=[];
  @State private pending:Pending={grants:[],operations:[]};
  @State private editRights:Rights={read:false,write:false,execute:false,mcp:false,autoApprove:false};
  @State private confirmedGrant:string='';
  @State private editVersion:number=0;
  @State private error:string='';
  @State private busy:boolean=false;
  @State private loaded:boolean=false;
  @State private expanded:string='';
  private active:boolean=false;
  private polling:boolean=false;
  private revision:number=0;
  private timer:number=-1;
  private changeNotice():void{
    this.revision++;this.loaded=false;this.pending={grants:[],operations:[]};
    this.expanded='';this.confirmedGrant='';this.error='';
    if(this.active)this.poll();
  }

  private text(zh:string,en:string):string{return this.language==='en'?en:zh;}
  private dark():boolean{return this.foreground==='#F0F4FC';}
  private muted():string{return this.dark()?'#BAC7DC':'#556883';}
  private line():string{return this.dark()?'#3C5069':'#DFE6F1';}
  private link():string{return this.dark()?'#ADCDFF':'#155FBD';}
  private danger():string{return this.dark()?'#FFA8AE':'#BC2940';}
  private highlight():string{return this.dark()?'#314762':'#EAF2FF';}
  private current():Workspace|undefined{return this.workspaces.find((w:Workspace)=>w.id===this.selected);}
  private project(w:Workspace):Channel|undefined{return this.channels.find((c:Channel)=>c.id===w.channel_id);}
  private available(w:Workspace):boolean{return !!w.active&&!w.revoked&&!this.project(w)?.dissolved;}
  private grant(w:Workspace,id:string):Grant|undefined{return w.grants.find((g:Grant)=>g.agent_id===id);}
  private rights(g?:Grant):Rights {
    const r=g?.state==='revoked'?undefined:g?.rights;
    return {read:!!r?.read,write:!!r?.write,execute:!!r?.execute,mcp:!!r?.mcp,
      autoApprove:r?.autoApprove===true && (!!r?.execute||!!r?.mcp)};
  }
  private refreshEdit(w:Workspace):void {
    const g=this.grant(w,this.agent);
    this.editVersion=g?.version||0;
    this.editRights=this.rights(g);
  }
  private changed(w:Workspace):boolean{
    const r=this.rights(this.grant(w,this.agent));
    const e=this.editRights;
    return r.read!==e.read||r.write!==e.write||r.execute!==e.execute||r.mcp!==e.mcp||r.autoApprove!==e.autoApprove;
  }
  private stale(w:Workspace):boolean{return this.editVersion!==(this.grant(w,this.agent)?.version||0);}
  private open(w:Workspace,id:string):void{
    this.confirmedGrant='';
    this.selected=w.id;
    this.agent=id;
    this.refreshEdit(w);
    this.expanded='';
    this.error='';
    this.onTop();
  }
  private async requests():Promise<Pending>{
    const all=await this.api.json<Pending>('/computer/pending');
    if(!this.approvalsOnly||!this.noticeKey)return all;
    // An old notification must never select the next grant for the same agent.
    const result=await this.api.json<AccessNotices>('/notification-history?key='+encodeURIComponent(this.noticeKey));
    const notice=result.items.find((n:AccessNotice)=>n.key===this.noticeKey&&!n.resolved);
    if(!notice)return {grants:[],operations:[]};
    return {
      grants:all.grants.filter((g:PendingGrant)=>notice.type==='access'&&notice.status==='grant_requested'&&
        g.workspace_id===notice.workspace_id&&g.agent_id===notice.sender_id),
      operations:all.operations.filter((o:Operation)=>notice.type==='operation'&&notice.status==='pending'&&notice.key==='operation:'+o.id)
    };
  }
  private async load():Promise<void> {
    const rev=++this.revision;
    const list:Workspace[]=this.approvalsOnly?[]:await this.api.json<Workspace[]>('/computer/workspaces'+(this.channelId?'?channelId='+encodeURIComponent(this.channelId):''));
    const pending=await this.requests();
    if(!this.active||this.revision!==rev)return;
    this.workspaces=list;
    this.pending=pending;
    if(this.confirmedGrant&&!this.grants().some((g:PendingGrant)=>this.confirmedGrant===this.reviewKey(g)))this.confirmedGrant='';
    if(!this.loaded){
      this.error='';
      if(this.approvalsOnly&&pending.operations.length===1&&this.noticeKey==='operation:'+pending.operations[0].id)
        this.expanded=pending.operations[0].id;
    }
    this.loaded=true;
  }
  private async poll():Promise<void>{
    if(this.polling||this.busy)return;
    this.polling=true;
    try{await this.load();}
    catch(e){if(this.active&&!this.loaded)this.error=(e as Error).message;}
    finally{this.polling=false;}
  }
  aboutToAppear():void{this.active=true;this.poll();this.timer=setInterval(()=>{this.poll();},4000);}
  aboutToDisappear():void{this.active=false;this.revision++;if(this.timer>=0)clearInterval(this.timer);}
  private async update(path:string,method:'PUT'|'POST',body:AccessBody|Decision,message:string,requestedAuto:boolean=false):Promise<void>{
    if(this.busy)return;
    this.busy=true;this.error='';this.revision++;this.confirmedGrant='';
    const folder=this.selected, id=this.agent;
    try{
      const response=await this.api.json<Ok>(path,method,body);
      if(!this.active)return;
      this.onChange();
      await this.load();
      if(!this.active||folder!==this.selected||id!==this.agent)return;
      const w=this.current();
      if(w&&this.agent)this.refreshEdit(w);
      this.expanded='';
      if(requestedAuto&&response.autoApprove!==true){
        this.error=this.text('服务器未确认自动审批。请核对实际申请的权限，升级服务器后再申请自动审批。',
          'The server did not confirm automatic approval. Review the actual request and update the server before requesting it again.');
      }else{
        this.getUIContext().getPromptAction().showToast({message});
      }
      this.onTop();
    }catch(e){if(this.active)this.error=(e as Error).message;}
    finally{if(this.active)this.busy=false;}
  }
  private decide(path:string,decision:string,version?:number):void{
    const body:Decision={decision,version};
    const message=decision==='approve'?this.text('已批准','Approved'):decision==='deny'?this.text('已拒绝','Denied'):this.text('已撤销','Revoked');
    this.update(path,'POST',body,message);
  }
  private save(w:Workspace):void{
    if(!this.available(w)||!w.canManage||this.stale(w)||!this.changed(w)||!this.hasRights())return;
    if(this.editRights.autoApprove&&!this.canAutomate(this.editRights))return;
    const body:AccessBody={version:this.editVersion,rights:this.editRights};
    this.update('/computer/workspaces/'+w.id+'/grants/'+this.agent,'PUT',body,this.text('请确认申请的权限','Review the requested access'),!!body.rights.autoApprove);
  }
  private canAutomate(r:Rights):boolean{
    return r.execute===true||r.mcp===true;
  }
  private reviewKey(g:PendingGrant):string{
    return [g.id,g.workspace_id,g.agent_id,g.version.toString(),JSON.stringify(g.rights)].join('|');
  }
  private canApprove(g:PendingGrant):boolean{
    return !this.busy && (!g.rights.autoApprove ||
      (g.rights.autoApprove===true && this.canAutomate(g.rights) && this.confirmedGrant===this.reviewKey(g)));
  }
  private approve(g:PendingGrant):void{
    if(!this.canApprove(g)||!this.grants().some((item:PendingGrant)=>this.reviewKey(item)===this.reviewKey(g)))return;
    const decision:Decision={decision:'approve',version:g.version};
    if(g.rights.autoApprove===true)decision.confirmAutoApprove=true;
    this.update('/computer/grants/'+g.id+'/decision','POST',decision,this.text('已批准','Approved'));
  }
  private revoke(w:Workspace,g?:Grant):void{
    this.getUIContext().showAlertDialog({
      title:g?this.text('撤销此智能体的全部权限？','Revoke all access for this agent?'):this.text('停用这个文件夹？','Disable this folder?'),
      message:(g?g.name+' · '+w.name:this.text('此文件夹的所有智能体将失去权限。','All agents will lose access to this folder.'))+
        '\n'+this.text('已完成的操作不会撤回。','Completed actions will remain.'),
      primaryButton:{value:this.text('取消','Cancel'),action:()=>{}},
      secondaryButton:{value:this.text('确认撤销','Revoke'),action:()=>{
        if(g)this.decide('/computer/grants/'+g.id+'/decision','revoke',g.version);
        else this.decide('/computer/workspaces/'+w.id+'/revoke','revoke');
      }}
    });
  }
  private change(key:string,value:boolean):void{
    const r=this.editRights;
    const execute=key==='execute'?value:r.execute;
    const mcp=key==='mcp'?value:!!r.mcp;
    this.editRights={read:key==='read'?value:r.read,write:key==='write'?value:r.write,
      execute,mcp,autoApprove:(execute||mcp)&&(key==='autoApprove'?value:!!r.autoApprove)};
  }
  private rightsText(r:Rights):string{
    return [r.mcp?this.text('浏览器与软件','Browser & software'):'',r.execute?this.text('运行命令','Run commands'):'',
      r.read?this.text('读取文件','Read files'):'',r.write?this.text('编辑文件','Edit files'):'',
      r.autoApprove?this.text('本人任务自动审批','Auto-approve owner tasks'):''].filter((s:string)=>s.length>0).join(' · ');
  }
  private status(w:Workspace,id:string):string{
    const g=this.grant(w,id);
    if(!this.available(w))return this.text('已停用','Disabled');
    if(g?.state==='pending'&&(!this.softwareOnly||g.rights.mcp))return this.text('待审批','Pending');
    if(g?.state==='approved'&&g.rights.autoApprove&&(!this.softwareOnly||g.rights.mcp))return this.text('自动审批','Auto-approval');
    if(g?.state==='approved'&&(!this.softwareOnly||g.rights.mcp))return this.softwareOnly?this.text('已开启','On'):this.text('已授权','Approved');
    return this.softwareOnly?this.text('未开启','Off'):this.text('未授权','No access');
  }
  private stateColor(w:Workspace,id:string):string{
    const g=this.grant(w,id);
    if(!this.available(w)||!g||(this.softwareOnly&&!g.rights.mcp))return this.muted();
    return g.state==='pending'?(this.dark()?'#FFCC80':'#985606'):g.state==='approved'?(this.dark()?'#69DEBD':'#00735F'):this.muted();
  }
  private location(w:Workspace):string{
    return w.device_name+' · '+(!this.available(w)?this.text('已停用','Disabled'):w.online?this.text('在线','Online'):this.text('离线','Offline'));
  }
  private rowKey(w:Workspace):string{
    return [w.id,this.location(w),this.project(w)?.name||'',w.name,w.path,
      w.agents.map((a:Agent)=>a.id+a.name+a.provider).join(','),w.grants.map((g:Grant)=>g.id+g.version.toString()).join(',')].join('|');
  }
  private showHelp():void{
    this.getUIContext().showAlertDialog({title:this.text('软件与命令权限说明','About app and command access'),
      message:this.text('选择电脑、项目文件夹和智能体，开启“操作浏览器与软件”，保存后确认。\n\n执行时电脑需在线。智能体可使用电脑上的工具打开网页、读取窗口和操作软件。运行脚本需另开“运行命令”。\n\n默认逐次审批。只想调整当前聊天，请进入私信或群聊的自动审批设置。重新授权文件夹会重置该授权下的聊天设置。',
        'Choose a computer, folder and agent. Enable Browser & software, save and review.\n\nKeep the PC online for tasks. The agent uses tools on the PC to open websites, read windows and use supported controls. Enable Run commands separately for scripts.\n\nReview is on by default. Adjust auto-approval in each chat. Reauthorizing the folder resets chat settings for this grant.'),
      confirm:{value:this.text('知道了','Got it'),action:()=>{}}});
  }
  @Builder private divider(){
    Divider().strokeWidth(0.5).color(this.line()).margin({left:16,right:16})
  }
  @Builder private help(){
    Button(){SymbolGlyph($r('sys.symbol.questionmark_circle')).fontSize(20).fontColor([this.link()])}
      .width(44).height(44).backgroundColor(Color.Transparent).accessibilityText(this.text('软件与命令权限说明','About app and command access')).onClick(()=>{this.showHelp();})
  }
  @Builder private note(message:string){
    Text(message).fontSize(13).lineHeight(20).fontColor(this.muted()).width('100%').textAlign(TextAlign.Start)
  }
  @Builder private autoWarning(){
    Column({space:6}){
      Text(this.text('高风险 · 本人任务无需逐次确认','High risk · No per-action confirmation'))
        .fontSize(15).fontWeight(FontWeight.Medium).fontColor(this.danger()).width('100%')
      Text(this.text('电脑所有人直接发起任务时，此智能体可按已授权限操作软件或运行命令。它使用电脑上的 Windows 账号，可能访问文件夹外的内容或更改系统。',
        'For tasks started directly by the PC owner, this agent can use approved apps or commands under the Windows account. It may access files outside this folder or change the system.'))
        .fontSize(14).lineHeight(21).fontColor(this.foreground).width('100%')
      this.note(this.text('其他成员发起的任务、文件回传和登录验证仍需你确认。智能体转交需在群内按方向另行设置自动审批。',
        'You still review requests from others, file delivery and sign-in checks. Set auto-approval separately for each group handoff direction.'))
    }.width('100%').padding(14).backgroundColor(this.dark()?'#382532':'#FFF2F1').borderRadius(14)
  }
  @Builder private avatar(a:Agent){
    AgentAvatar({name:a.name,provider:a.provider||'',portrait:this.avatars[a.id]||'',diameter:38,dark:this.dark(),accent:this.accent})
  }
  @Builder private pill(w:Workspace,id:string){
    Text(this.status(w,id)).fontSize(12).fontWeight(FontWeight.Medium).fontColor(this.stateColor(w,id))
      .padding({left:10,right:10,top:5,bottom:5}).backgroundColor(this.dark()?'#1C283A':'#F1F5FA').borderRadius(16)
  }
  @Builder private agentRow(w:Workspace,a:Agent){
    Row({space:12}){
      this.avatar(a)
      Text(a.name).fontSize(16).fontColor(this.foreground).layoutWeight(1).maxLines(2).textOverflow({overflow:TextOverflow.Ellipsis})
      this.pill(w,a.id)
      SymbolGlyph($r('sys.symbol.chevron_right')).fontSize(13).fontColor([this.muted()])
    }.padding({top:13,bottom:13,left:16,right:16}).width('100%').focusable(true).accessibilityGroup(true).onClick(()=>{this.open(w,a.id);})
  }
  @Builder private agentList(w:Workspace){
    Column(){
      ForEach(w.agents,(a:Agent,index:number)=>{
        if(index>0){this.divider()}
        this.agentRow(w,a)
      },(a:Agent)=>this.rowKey(w)+a.id)
      if(!w.agents.length){Text(this.text('请先在相关会话中添加智能体。','Add an agent to the conversation first.')).fontSize(14).fontColor(this.muted()).width('100%').padding(16)}
    }.width('100%').backgroundColor(this.surface).borderRadius(18).clip(true)
  }
  @Builder private folder(w:Workspace,showPath:boolean){
    Row({space:12}){
      Stack(){SymbolGlyph($r('sys.symbol.folder')).fontSize(22).fontColor([this.link()])}
        .width(40).height(40).backgroundColor(this.highlight()).borderRadius(13)
      Column({space:5}){
        Text(w.name).fontWeight(FontWeight.Medium).fontSize(16).fontColor(this.foreground).width('100%').wordBreak(WordBreak.BREAK_ALL)
        Text(this.location(w)).fontSize(13).fontColor(this.muted()).width('100%')
        if(this.project(w)?.name){Text(this.project(w)?.name||'').fontSize(13).fontColor(this.muted()).width('100%')}
        if(showPath){Text(w.path).fontSize(13).fontColor(this.muted()).width('100%').wordBreak(WordBreak.BREAK_ALL)}
      }.layoutWeight(1).alignItems(HorizontalAlign.Start)
      if(!showPath&&!this.softwareOnly){SymbolGlyph($r('sys.symbol.chevron_right')).fontSize(14).fontColor([this.muted()])}
    }.width('100%').padding(16).alignItems(VerticalAlign.Center)
  }
  @Builder private overview(){
    Row({space:10}){
      Text(this.softwareOnly?this.text('选择智能体，管理它使用浏览器和软件的权限。','Choose an agent to manage browser and software access.'):
        this.text('选择文件夹，查看每个智能体的权限。','Choose a folder to review each agent’s access.')).fontSize(14).lineHeight(21).fontColor(this.muted()).layoutWeight(1)
      this.help()
    }.width('100%')
    if(!this.workspaces.length){
      Column({space:12}){
        SymbolGlyph($r('sys.symbol.folder_badge_plus')).fontSize(36).fontColor([this.link()])
        Text(this.text('先在电脑上添加文件夹','Add a folder on your computer')).fontSize(17).fontWeight(FontWeight.Medium).fontColor(this.foreground).textAlign(TextAlign.Center)
        Text(this.text('在电脑上打开千机，选择对应的私信或项目群，添加项目文件夹。之后就可以在手机上管理权限。','Open Qianji on the computer. Choose a direct chat or group and add a folder. Then manage access here.')).fontSize(14).lineHeight(21).fontColor(this.muted()).textAlign(TextAlign.Center)
      }.padding({top:32,bottom:32,left:20,right:20}).width('100%').backgroundColor(this.surface).borderRadius(18)
    }
    ForEach(this.workspaces,(w:Workspace)=>{
      if(this.softwareOnly){
        Column(){
          this.folder(w,false)
          this.divider()
          this.agentList(w)
        }.width('100%').backgroundColor(this.surface).borderRadius(18).clip(true)
      }else{
        Column(){this.folder(w,false)}.width('100%').backgroundColor(this.surface).borderRadius(18).focusable(true).accessibilityGroup(true).onClick(()=>{this.open(w,'');})
      }
    },(w:Workspace)=>this.rowKey(w))
  }
  @Builder private rightRow(w:Workspace,key:string,title:string,description:string,on:boolean) {
    Row({space:14}){
      Column({space:5}){
        Text(title).fontSize(16).fontWeight(FontWeight.Medium).fontColor(this.foreground).width('100%')
        this.note(description)
      }.layoutWeight(1).alignItems(HorizontalAlign.Start)
      Toggle({type:ToggleType.Switch,isOn:on}).selectedColor(this.accent)
        .enabled(w.canManage&&this.available(w)&&!this.stale(w)&&!this.busy&&(key!=='autoApprove'||this.canAutomate(this.editRights)))
        .accessibilityText(title+'，'+description).onChange((value:boolean)=>{this.change(key,value);})
    }.padding({left:16,right:14,top:14,bottom:14}).width('100%')
  }
  @Builder private editor(w:Workspace,a:Agent){
    Row({space:12}){
      this.avatar(a)
      Text(a.name).fontSize(19).fontWeight(FontWeight.Bold).fontColor(this.foreground).layoutWeight(1)
      this.pill(w,a.id)
    }.width('100%')
    Column(){this.folder(w,true)}.width('100%').backgroundColor(this.surface).borderRadius(18)
    if(!this.available(w)){
      this.note(this.text('这个文件夹或项目已停用，请在电脑端查看。','This folder or project is disabled. Check it on the PC.'))
    }else if(!w.canManage){
      this.note(this.text('仅电脑所有人可更改权限。','Only this computer’s owner can change access.'))
    }else if(this.stale(w)){
      this.note(this.text('其他设备更新了这份授权。请先载入最新权限。','Access changed on another device. Reload before editing.'))
      Button(this.text('载入最新权限','Reload access')).width('100%').height(44).fontColor(this.link()).backgroundColor(this.surface).onClick(()=>{this.refreshEdit(w);})
    }else if(!w.online){
      this.note(this.text('电脑离线。可先设置权限，执行时需要电脑在线。','This computer is offline. Set permissions now and reconnect to run tasks.'))
    }
    if(!this.grants().length||this.stale(w)){
      Column(){
        this.rightRow(w,'mcp',this.text('操作浏览器与软件','Browser & software'),this.text('打开网页、读取窗口和操作软件','Open websites, read windows and use apps'),!!this.editRights.mcp)
        this.divider()
        this.rightRow(w,'execute',this.text('运行命令','Run commands'),this.text('安装工具或运行脚本','Install tools or run scripts'),this.editRights.execute)
        this.divider()
        this.rightRow(w,'read',this.text('读取文件','Read files'),this.text('查看文件夹中的内容','View files in this folder'),this.editRights.read)
        this.divider()
        this.rightRow(w,'write',this.text('编辑文件','Edit files'),this.text('创建、修改并保存文件','Create, edit and save files'),this.editRights.write)
      }.width('100%').backgroundColor(this.surface).borderRadius(18)
      Text(this.text('文件夹默认设置','Folder defaults')).fontColor(this.muted()).fontSize(14).width('100%')
      Column(){
        this.rightRow(w,'autoApprove',this.text('本人任务自动审批','Auto-approve owner tasks'),
          this.canAutomate(this.editRights)?this.text('仅限电脑所有人直接发起的任务，默认关闭','Only for tasks the PC owner starts directly. Off by default.'):
            this.text('先开启操作浏览器与软件或运行命令','Enable Browser & software or Run commands first'),!!this.editRights.autoApprove)
      }.width('100%').backgroundColor(this.surface).borderRadius(18)
      if(this.editRights.autoApprove){this.autoWarning()}
      Row({space:8}){
        Text(this.text('单独调整私信或群聊，请回到对应聊天，点电脑旁的审批按钮。重新授权会重置聊天设置。',
          'This sets the folder default. Check Approvals in each chat for overrides. Reauthorizing resets those overrides.'))
          .fontSize(13).lineHeight(20).fontColor(this.muted()).layoutWeight(1)
        this.help()
      }.width('100%')
      if(this.available(w)&&w.canManage&&!this.stale(w)){
        if(this.hasRights()||!this.changed(w)){
          if(this.changed(w)&&this.grant(w,this.agent)?.state==='approved'){
            this.note(this.text('提交后，原授权将暂停，重新批准后生效。','Saving pauses existing access until you approve the new permissions.'))
          }
          Button(this.busy?this.text('保存中…','Saving…'):this.text('保存并申请授权','Save & request access')).width('100%').height(48)
            .fontColor(Color.White).backgroundColor(this.accent).borderRadius(15)
            .enabled(!this.busy&&this.hasRights()&&this.changed(w)).onClick(()=>{this.save(w);})
        }else{
          this.note(this.text('已关闭所有开关，点击下方撤销即可停止授权。','All switches are off. Revoke below to remove access.'))
        }
        if(this.grant(w,this.agent)&&this.grant(w,this.agent)?.state!=='revoked'){
          Button(this.text('撤销此智能体的全部权限','Revoke all access for this agent')).fontColor(this.danger()).fontSize(14)
            .backgroundColor(Color.Transparent).width('100%').height(46).enabled(!this.busy).onClick(()=>{this.revoke(w,this.grant(w,this.agent));})
        }
      }
    }
  }
  private hasRights():boolean{return this.editRights.read||this.editRights.write||this.editRights.execute||!!this.editRights.mcp;}
  private grants():PendingGrant[]{
    if(this.approvalsOnly)return this.pending.grants;
    if(!this.selected||!this.agent)return [];
    return this.pending.grants.filter((g:PendingGrant)=>g.workspace_id===this.selected&&g.agent_id===this.agent&&g.version===this.editVersion);
  }
  private operations():Operation[]{
    if(this.approvalsOnly)return this.pending.operations;
    const w=this.current();
    if(!w||!this.agent)return [];
    const grant=this.grant(w,this.agent);
    return this.pending.operations.filter((o:Operation)=>!!grant&&o.grant_id===grant.id);
  }
  @Builder private grantReview(g:PendingGrant){
    Column({space:12}){
      if(this.approvalsOnly) {
        Text(g.agent_name+' · '+g.workspace_name).fontSize(17).fontWeight(FontWeight.Medium).fontColor(this.foreground).width('100%').wordBreak(WordBreak.BREAK_ALL)
        this.note(g.device_name)
        Text(g.path).fontSize(13).fontColor(this.muted()).width('100%').wordBreak(WordBreak.BREAK_ALL)
      }
      Text(this.text('申请的权限','Requested permissions')).fontSize(13).fontColor(this.muted()).width('100%')
      Text(this.rightsText(g.rights)).fontSize(16).lineHeight(24).fontColor(this.foreground).width('100%')
      if(g.rights.autoApprove){
        this.autoWarning()
        Row({space:10}){
          Toggle({type:ToggleType.Checkbox,isOn:this.confirmedGrant===this.reviewKey(g)})
            .enabled(!this.busy&&this.canAutomate(g.rights)).selectedColor(this.accent)
            .accessibilityText(this.text('确认自动审批的风险及范围','Confirm the risk and scope of auto-approval'))
            .onChange((checked:boolean)=>{this.confirmedGrant=checked?this.reviewKey(g):'';})
          Text(this.text('我已核对电脑、智能体和权限，同意上述自动审批。','I checked the computer, agent and permissions and agree to auto-approval.'))
            .fontSize(14).lineHeight(21).fontColor(this.foreground).layoutWeight(1)
        }.width('100%')
      }else if(g.rights.execute||g.rights.mcp){
        this.note(this.text('软件和命令会使用这台电脑的 Windows 账号，可能访问文件夹外的内容。每次操作仍需你批准。','Apps and commands use this PC’s Windows account and may access files outside the folder. Approve every action separately.'))
      }
      Column({space:8}){
        Button(this.text('拒绝','Decline')).fontColor(this.danger()).backgroundColor(Color.Transparent).height(46).width('100%')
          .enabled(!this.busy).onClick(()=>{this.decide('/computer/grants/'+g.id+'/decision','revoke',g.version);})
        Button(g.rights.autoApprove?this.text('批准并自动审批','Allow auto-approval'):this.text('批准权限','Approve access'))
          .fontColor(Color.White).backgroundColor(this.accent).height(46).borderRadius(15).width('100%')
          .enabled(this.canApprove(g)).onClick(()=>{this.approve(g);})
      }.width('100%')
    }.padding(18).backgroundColor(this.surface).borderRadius(18).width('100%').alignItems(HorizontalAlign.Start)
  }
  @Builder private approvals(){
    if(!this.approvalsOnly&&(this.grants().length||this.operations().length)){
      Text(this.text('等待你授权','Awaiting your approval')).fontSize(17).fontWeight(FontWeight.Medium).fontColor(this.foreground).width('100%')
    }
    ForEach(this.grants(),(g:PendingGrant)=>{this.grantReview(g)},(g:PendingGrant)=>this.reviewKey(g))
  ForEach(this.operations(),(o:Operation)=>{
   Column({space:12}){
    Text(o.agent_name+' · '+(o.kind==='mcp'?this.text('请求操作软件','Requests an MCP action'):this.text('请求运行命令','Requests a command'))).fontWeight(FontWeight.Bold).fontColor(this.foreground).width('100%')
    Text(o.device_name+' · '+o.workspace_name).fontSize(13).fontColor(this.muted()).width('100%').wordBreak(WordBreak.BREAK_ALL)
    if(approvalExplanation(o.approvalReason||'',this.language)){
      Text(approvalExplanation(o.approvalReason||'',this.language)).fontSize(14).lineHeight(21).fontColor(this.foreground).width('100%')
    }
    Column({space:6}){
      Text(operationLabel(o.summary,this.language)).fontSize(16).fontWeight(FontWeight.Medium).fontColor(this.foreground).width('100%')
      Text(operationTarget(o.summary)).fontSize(14).fontColor(this.foreground).width('100%').wordBreak(WordBreak.BREAK_ALL).copyOption(CopyOptions.InApp)
    }.width('100%').padding(12).backgroundColor(this.highlight()).borderRadius(12)
    Button(this.expanded===o.id?this.text('收起操作详情','Hide details'):this.text('查看详情并决定','Review and decide')).width('100%').fontColor(this.accent).backgroundColor(Color.Transparent).onClick(()=>{this.expanded=this.expanded===o.id?'':o.id;})
    if(this.expanded===o.id){
     Text(this.text('请核对下面的程序、参数和执行位置。它会使用 Windows 账号，可能访问项目以外的文件或网络。只批准你确认过的操作。','Review the program, arguments and location. It runs as your Windows account and can access other files or the network. Only approve an action you recognize.')).fontSize(13).fontColor(this.muted()).width('100%')
     Text(this.text('程序','Program')+'\n'+o.summary.program).fontSize(13).fontColor(this.foreground).width('100%').wordBreak(WordBreak.BREAK_ALL).copyOption(CopyOptions.InApp)
     Text(this.text('启动参数（逐项）','Launch arguments')+'\n'+(o.summary.args?.length?JSON.stringify(o.summary.args,null,2):this.text('无','None'))).fontSize(13).fontColor(this.foreground).width('100%').wordBreak(WordBreak.BREAK_ALL).copyOption(CopyOptions.InApp)
     Text(this.text('执行文件夹','Working folder')+'\n'+o.summary.cwd).fontSize(13).fontColor(this.foreground).width('100%').wordBreak(WordBreak.BREAK_ALL)
     if(o.summary.mcp){Text(this.text('软件操作详情（MCP）','Software request (MCP)')+'\n'+JSON.stringify(o.summary.mcp,null,2)).fontFamily('monospace').fontSize(13).fontColor(this.foreground).width('100%').wordBreak(WordBreak.BREAK_ALL).copyOption(CopyOptions.InApp)}
     Button(this.text('仅批准这一次','Approve once')).width('100%').backgroundColor(this.accent).enabled(!this.busy).onClick(()=>{this.decide('/computer/operations/'+o.id+'/decision','approve');})
     Button(this.text('拒绝执行','Deny')).width('100%').fontColor(this.danger()).backgroundColor(Color.Transparent).enabled(!this.busy).onClick(()=>{this.decide('/computer/operations/'+o.id+'/decision','deny');})
    }
   }.padding(18).backgroundColor(this.surface).borderRadius(20).width('100%').alignItems(HorizontalAlign.Start)
  },(o:Operation)=>o.id)
 }
  @Builder private folderDetail(w:Workspace){
    Column(){this.folder(w,true)}.width('100%').backgroundColor(this.surface).borderRadius(18)
    Text(this.text('智能体权限','Agent access')).fontSize(16).fontWeight(FontWeight.Medium).fontColor(this.foreground).width('100%')
    this.agentList(w)
    if(w.canManage&&this.available(w)){
      Button(this.text('撤销此文件夹的全部权限','Revoke all access to this folder')).fontSize(14).fontColor(this.danger()).height(46)
        .width('100%').backgroundColor(Color.Transparent).enabled(!this.busy).onClick(()=>{this.revoke(w);})
    }
  }
  private currentAgent():Agent|undefined{return this.current()?.agents.find((a:Agent)=>a.id===this.agent);}
  build(){
    Column({space:14}){
      if(this.error){Text(this.error).fontSize(14).fontColor(this.danger()).width('100%')}
      if(!this.loaded){
        if(!this.error){LoadingProgress().width(42).height(42).color(this.accent).alignSelf(ItemAlign.Center)}
        else{Button(this.text('重试','Retry')).backgroundColor(this.surface).fontColor(this.link()).onClick(()=>{this.error='';this.poll();})}
      }else if(this.approvalsOnly){
        this.approvals()
        if(!this.pending.grants.length&&!this.pending.operations.length){this.note(this.noticeKey?this.text('申请已处理或已失效，请返回通知。','Request closed or expired. Return to Notifications.'):this.text('没有待处理的授权','No pending approvals'))}
      }else if(!this.selected){
        this.overview()
      }else if(!this.current()||(this.agent&&!this.currentAgent())){
        this.note(this.text('文件夹或智能体已不可用，请返回列表。','Folder or agent unavailable. Return to the list.'))
      }else{
        ForEach(this.workspaces.filter((w:Workspace)=>w.id===this.selected),(w:Workspace)=>{
          if(this.agent){
            this.editor(w,this.currentAgent()!)
            this.approvals()
          }else{
            this.folderDetail(w)
          }
        },(w:Workspace)=>this.rowKey(w)+':'+this.agent)
      }
    }.width('100%').alignItems(HorizontalAlign.Start)
  }
}
