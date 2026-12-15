import { AgentProfile } from './AgentProfile';
import { NativeApi, ApiFailure } from '../lib/Api';
import { LocalStore } from '../lib/LocalStore';
import { ComputerTarget, Person, WorkChange, WorkScope, WorkSession, WorkSessions } from '../lib/Models';
import { initialWorkspace, nativeSessionHint, validWorkState, workPath, workUpdate } from '../lib/SessionPolicy';
import { AgentAvatar } from './AgentAvatar';

@Component
export struct NativeWorkSessions {
  api:NativeApi=new NativeApi(new LocalStore());
  channelId:string='';
  channelName:string='';
  group:boolean=false;
  members:Person[]=[];
  @Link avatars:Record<string,string>;
  targets:ComputerTarget[]=[];
  preferredAgent:string='';
  preferredWorkspace:string='';
  chatOnly:boolean=false;
  foreground:string='#17253B';
  accent:string='#247BFF';
  surface:string='#DFFFFFFF';
  language:string='zh-CN';
  onTop:()=>void=()=>{};
  onContinue:(agentId:string,target:ComputerTarget|undefined,currentId:string)=>void=()=>{};
  onPreview:()=>void=()=>{};
  onManage:()=>void=()=>{};
  onError:(err:Error)=>void=()=>{};
  @Prop blocked:boolean=false;
  @Link editor:string;
  @State private agent:string='';
  @State private folder:string='';
  @State private page:WorkSessions|undefined=undefined;
  @State private loading:boolean=false;
  @State private stale:boolean=false;
  @State private issue:string='';
  @State private draft:string='';
  @Link section:string;
  onClose:()=>void=()=>{};
  onAgent:(agent:string)=>void=()=>{};
  @State private expanded:boolean=false;
  @State private showHistory:boolean=false;
  @State private showVaultHelp:boolean=false;
  private epoch:number=0;
  private active:boolean=false;

  aboutToAppear():void{
    this.active=true;
    this.agent=this.members.find((item:Person)=>item.id===this.preferredAgent)?.id||this.members[0]?.id||'';
    this.folder=initialWorkspace(this.targets,this.agent,this.preferredWorkspace,this.chatOnly);
    this.request();
  }
  aboutToDisappear():void{this.active=false;this.epoch++;this.draft='';}
  private text(zh:string,en:string):string{return this.language==='en'?en:zh;}
  private dark():boolean{return this.foreground==='#F0F4FC';}
  private muted():string{return this.dark()?'#B7C6DC':'#50627E';}
  private link():string{return this.dark()?'#AFD1FF':'#1259AA';}
  private tint():string{return this.dark()?'#2A4261':'#EAF3FF';}
  private danger():string{return this.dark()?'#FFAFBD':'#AD2642';}
  private scope():WorkScope{return {channelId:this.channelId,agentId:this.agent,workspaceId:this.folder};}
  private name():string{return this.members.find((m:Person)=>m.id===this.agent)?.name||'';}
  private projects():ComputerTarget[]{return this.targets.filter((row:ComputerTarget)=>row.agentId===this.agent);}
  private target():ComputerTarget|undefined{return this.projects().find((row:ComputerTarget)=>row.workspaceId===this.folder);}
  private folderLabel(row:ComputerTarget):string {
    const repeated=this.projects().some((other:ComputerTarget)=>other.workspaceId!==row.workspaceId&&
      other.deviceName===row.deviceName&&other.workspaceName===row.workspaceName&&other.projectName===row.projectName);
    return (row.projectName&&row.projectName!==row.workspaceName?row.projectName+' / ':'')+row.workspaceName+
      (repeated?' · #'+row.workspaceId.slice(-6):'');
  }
  private label(row?:ComputerTarget):string {
    if(!row)return this.text('仅讨论','Chat only');
    return (row.online?'':this.text('离线 · ','Offline · '))+row.deviceName+' / '+this.folderLabel(row);
  }
  private options():SelectOption[]{
    const rows:SelectOption[]=[{value:this.label()}];
    for(const item of this.projects())rows.push({value:this.label(item)});
    return rows;
  }
  private current():WorkSession|undefined {
    return this.page?.sessions.find((item:WorkSession)=>item.id===this.page?.currentId);
  }
  private history():WorkSession[] {
    return this.page?.sessions.filter((item:WorkSession)=>item.id!==this.page?.currentId)||[];
  }
  private busy():boolean{return this.loading||this.blocked;}
  private changeScope(agent:string,workspace:string):void{
    if(this.busy()||this.editor||(this.agent===agent&&this.folder===workspace))return;
    this.page=undefined;this.agent=agent;this.folder=workspace;this.showHistory=false;this.showVaultHelp=false;this.request();
  }
  private async request(change?:WorkChange):Promise<void>{
    if(!this.active||this.loading||!this.agent)return;
    const epoch=++this.epoch;
    const scope=this.scope();
    this.loading=true;this.issue='';
    try{
      const updated=change?await this.api.json<WorkSessions>('/work-sessions','POST',change):
        await this.api.json<WorkSessions>(workPath(scope));
      if(!this.active||epoch!==this.epoch)return;
      if(!validWorkState(updated,this.group))throw new Error('INVALID_WORK_SESSIONS');
      if(change&&change.action==='select'&&updated.currentId!==change.id)throw new Error('STALE_WORK_SESSION');
      this.page=updated;this.stale=false;this.editor='';this.draft='';this.expanded=false;
      if(change){
        if(change.action!=='delete')this.showHistory=false;
        try{this.getUIContext().getPromptAction().showToast({message:
          change.action==='compact'?this.text('已整理摘要','Summary updated'):
          change.action==='delete'?this.text('已删除工作会话','Work session deleted'):
          change.action==='save'?this.text('已保存','Saved'):this.text('已切换工作会话','Work session selected')});}catch{}
      }
    }catch(e){
      if(!this.active||epoch!==this.epoch)return;
      const code=(e as ApiFailure).status;
      if(code===401){this.onError(e as Error);return;}
      this.stale=true;
      if(code===403||code===404){this.page=undefined;this.editor='';this.draft='';}
      this.issue=code===409?this.text('会话状态已变化，请刷新核对后再操作。','Session changed. Refresh and check it before trying again.'):
        code===404?this.text('找不到这条对话，请返回聊天确认所选电脑和文件夹。','Conversation unavailable. Check the computer and folder in chat.'):
        code===403?this.text('当前会话权限已变化，请返回聊天重新选择。','Access changed. Return to chat and select a target again.'):
        code===400||code===422?(e as Error).message:
        this.text('暂时无法核对会话。请先刷新，避免重复操作。','Could not verify the session. Refresh before retrying.');
    }finally{
      if(this.active&&epoch===this.epoch){this.loading=false;this.onTop();}
    }
  }
  private begin(field:string,value:string=''):void{
    if(this.busy()||this.stale)return;
    this.editor=field;this.draft=value;this.onTop();
  }
  private change():WorkChange|undefined{
    if(!this.page||!this.editor||this.stale)return undefined;
    return workUpdate(this.scope(),this.page,this.editor==='create'?'create':'save',this.page.currentId,this.editor,this.draft);
  }
  private save():void{
    const body=this.change();
    if(body&&!this.busy())this.request(body);
  }
  private decide(action:string,item:WorkSession):void{
    if(!this.active||this.busy()||!this.page||this.stale)return;
    const body=workUpdate(this.scope(),this.page,action,item.id);
    if(!body)return;
    const title=action==='delete'?this.text('删除这条工作会话？','Delete this work session?'):
      action==='compact'?this.text('整理这段对话的摘要？','Summarize this conversation?'):
      this.text('切换工作会话？','Switch work session?');
    const hint=action==='delete'?this.text('该会话的记忆和摘要将删除，聊天消息仍会保留。','Session notes and the summary will be deleted. Chat messages are kept.'):
      action==='compact'?this.text('较早的内容将整理为摘要，细节可能省略，聊天原文仍保留。','Older content will be summarized. Details may be omitted. Original chat messages are kept.'):
      this.text('后续在此范围内发给该智能体的消息会使用所选会话。','New messages to this agent in this scope will use the selected session.');
    this.getUIContext().showAlertDialog({title:title,message:this.name()+' · '+this.label(this.target())+'\n'+item.title+'\n\n'+hint,
      primaryButton:{value:this.text('取消','Cancel'),action:()=>{}},
      secondaryButton:{value:action==='delete'?this.text('删除','Delete'):this.text('确认','Confirm'),action:()=>{
        if(this.active&&!this.busy()&&!this.stale&&this.page?.revision===body.revision&&this.agent===body.agentId&&this.folder===body.workspaceId)this.request(body);
      }}});
  }
  private fieldTitle(field:string):string{
    switch(field){
      case 'create':return this.text('新建工作会话','New work session');
      case 'title':return this.text('修改会话名称','Rename session');
      case 'sharedNotes':return this.group?this.text('群共享记忆','Group memory'):this.text('项目共享记忆','Shared project memory');
      case 'personalNotes':return this.text('个人记忆','Personal memory');
      default:return this.text('会话记忆','Session memory');
    }
  }
  private description(field:string):string{
    switch(field){
      case 'create':return this.text('创建后将切换到新会话，原有会话可随时切回。','A new session becomes active. You can switch back at any time.');
      case 'title':return this.text('起一个容易辨认的名字，方便跨设备继续工作。','Choose a name that is easy to find on any device.');
      case 'sharedNotes':return this.text('这些信息将分享给项目成员及参与协作的智能体。','These notes are shared with project members and participating agents.');
      case 'personalNotes':return this.text('用于自己的智能体私信，不带入群聊。','For private chats with your own agents. Kept out of group chats.');
      default:return this.text('记录当前任务、重要决定或下一步安排。','Keep the current task, key decisions or next steps here.');
    }
  }
  private date(item:WorkSession):string {
    return item.updated>0?new Date(item.updated).toLocaleString(this.language==='en'?'en-SG':'zh-CN',
      {month:'short',day:'numeric',hour:'2-digit',minute:'2-digit'}):'';
  }
  private sessionStatus(item:WorkSession):string{
    if(item.stale)return this.text('原对话已失效，请在电脑上重新关联。','Link expired. Reconnect the conversation on your computer.');
    if(!this.folder)return this.text('仅讨论。千机保存对话进度，此处不会操作电脑。','Chat only. Qianji keeps context. Computer actions are off.');
    const provider=this.page?.provider||this.members.find((member:Person)=>member.id===this.agent)?.provider||'';
    const hint=this.target()?.isOwner&&this.page?.installationId?
      nativeSessionHint(provider,this.group,item.linked===true,this.language,item.native):'';
    if(item.linked)return hint||(item.native?
      this.text('已接上电脑对话。请避免两端同时发送。','Resumed on your computer. Send from one device at a time.'):
      this.text('已关联，发消息后继续。请等电脑回复完再发送。','Linked. Send a message once the computer finishes replying.'));
    if(item.native)return this.text('正在使用千机在电脑上新建的对话。','Using a conversation created by Qianji on your computer.')+(hint?'\n'+hint:'');
    return hint||this.text('千机会保存这段对话的进度。','Qianji keeps track of this conversation.');
  }
  @Builder private chooser(){
    Column({space:12}){
      AgentProfile({name:this.name(),provider:this.members.find((m:Person)=>m.id===this.agent)?.provider||'',
        portrait:this.avatars[this.agent]||'',accent:this.accent,dark:this.dark(),language:this.language,
        subtitle:this.group?this.channelName:this.text('私信','Private chat'),section:this.section,
        refreshable:this.section!=='vault'&&!this.busy(),onRefresh:()=>{this.request();},onBack:()=>{this.onClose();},
        onSelect:(key:string)=>{
          if(key==='computer'){this.onAgent(this.agent);this.onPreview();return;}
          this.section=key;this.onTop();
        }
      })
      if(this.section!=='vault'){
      if(this.group||this.members.length>1){
      Scroll(){
        Row({space:8}){
          ForEach(this.members,(person:Person)=>{
            Row({space:8}){
              AgentAvatar({name:person.name,provider:person.provider||'',portrait:this.avatars[person.id]||'',diameter:32,dark:this.dark(),accent:this.accent})
              Text(person.name).fontSize(15).fontWeight(FontWeight.Medium).fontColor(this.agent===person.id?this.link():this.foreground)
                .constraintSize({maxWidth:155}).maxLines(1).textOverflow({overflow:TextOverflow.Ellipsis})
            }.padding({left:8,right:14,top:7,bottom:7}).borderRadius(22).accessibilityGroup(true).focusable(true)
              .backgroundColor(this.agent===person.id?this.tint():this.surface).enabled(!this.busy())
              .onClick(()=>{if(person.id!==this.agent)this.changeScope(person.id,initialWorkspace(this.targets,person.id,'',this.chatOnly));})
          },(person:Person)=>person.id)
        }
      }.scrollable(ScrollDirection.Horizontal).scrollBar(BarState.Off).width('100%').align(Alignment.Start)
      }
      Row({space:8}){
        SymbolGlyph(this.folder?$r('sys.symbol.desktop'):$r('sys.symbol.message')).fontSize(18).fontColor([this.link()])
        if(this.projects().length){
          Select(this.options()).value(this.target()?.deviceName||this.label()).layoutWeight(1).height(46).fontColor(this.foreground)
            .accessibilityText(this.label(this.target()))
            .backgroundColor(this.surface).enabled(!this.busy()).onSelect((index:number)=>{
              this.changeScope(this.agent,index>0?this.projects()[index-1]?.workspaceId||'':'');
            })
        }else{
          Text(this.label()).layoutWeight(1).height(44).fontColor(this.foreground)
        }
      }.width('100%').padding({left:14,right:6}).backgroundColor(this.surface).borderRadius(16)
      if(this.target()){
        Text(this.folderLabel(this.target()!)).fontSize(13).fontColor(this.muted()).width('100%')
          .padding({left:10,right:10}).maxLines(2).textOverflow({overflow:TextOverflow.Ellipsis})
      }
      }
    }.width('100%').alignItems(HorizontalAlign.Start)
  }
  @Builder private edit(){
    Column({space:12}){
      Text(this.name()+' · '+this.label(this.target())).fontSize(13).fontColor(this.muted()).width('100%')
      Text(this.fieldTitle(this.editor)).fontSize(19).fontWeight(FontWeight.Bold).fontColor(this.foreground).width('100%')
      Text(this.description(this.editor)).fontColor(this.muted()).fontSize(14).lineHeight(21).width('100%')
      if(this.editor==='title'||this.editor==='create'){
        TextInput({text:this.draft,placeholder:this.text('会话名称','Session name')}).maxLength(50).fontColor(this.foreground)
          .placeholderColor(this.muted()).backgroundColor(this.tint()).onChange((value:string)=>{this.draft=value;})
      }else{
        TextArea({text:this.draft,placeholder:this.text('写下需要记住的内容','What should the agent remember?')}).maxLength(1800)
          .fontColor(this.foreground).placeholderColor(this.muted()).height(178).fontSize(15).backgroundColor(this.tint())
          .copyOption(CopyOptions.InApp).onChange((value:string)=>{this.draft=value;})
        Text(this.text('请勿填写密码、验证码或密钥。','Keep passwords, codes and keys out of notes.')+'  '+this.draft.length.toString()+'/1800')
          .fontSize(12).fontColor(this.muted()).width('100%')
      }
      Row({space:10}){
        Button(this.text('取消','Cancel')).height(46).layoutWeight(1).fontColor(this.link()).backgroundColor(this.tint())
          .onClick(()=>{this.editor='';this.draft='';})
        Button(this.editor==='create'?this.text('创建并使用','Create & use'):this.text('保存','Save')).height(46).layoutWeight(1)
          .fontColor(Color.White).backgroundColor(this.accent).enabled(!!this.change()).onClick(()=>{this.save();})
      }.width('100%')
    }.width('100%').padding(16).borderRadius(18).backgroundColor(this.surface).enabled(!this.busy())
  }
  @Builder private mainSession(item:WorkSession){
    Column({space:10}){
      Row({space:6}){
        Text(this.text('当前会话','Active session')).fontSize(13).fontWeight(FontWeight.Medium)
          .fontColor(this.link()).layoutWeight(1).maxLines(2).textOverflow({overflow:TextOverflow.Ellipsis})
        Button(this.text('改名','Rename')).fontSize(14).height(42).fontColor(this.link()).backgroundColor(Color.Transparent)
          .onClick(()=>{this.begin('title',item.title);})
      }.width('100%')
      Text(item.title).fontSize(19).fontWeight(FontWeight.Bold).fontColor(this.foreground).width('100%').wordBreak(WordBreak.BREAK_ALL)
      Text(this.sessionStatus(item))
        .fontSize(13).fontColor(item.stale?this.danger():this.muted()).lineHeight(20).width('100%')
      if(this.folder&&this.target()?.online!==true){
        Text(this.text('这台电脑已离线，恢复连接后可继续。','Computer offline. Reconnect and refresh to continue.'))
          .fontSize(13).fontColor(this.danger()).lineHeight(20).width('100%')
      }
      Row({space:10}){
        Button(this.text('继续对话','Continue')).fontSize(15).fontColor(Color.White).backgroundColor(this.accent)
          .height(46).layoutWeight(1).borderRadius(14).enabled(!item.stale&&(!this.folder||this.target()?.online===true))
          .onClick(()=>{this.onContinue(this.agent,this.target(),item.id);})
        Button(this.text('新建会话','New session')).fontSize(15).fontColor(this.link()).backgroundColor(this.tint())
          .height(46).layoutWeight(1).borderRadius(14).onClick(()=>{this.begin('create');})
      }.width('100%')
      if(this.history().length){
        Row({space:8}){
          Text(this.text('切换会话','Switch session')).fontColor(this.foreground).fontSize(15).layoutWeight(1)
          Text(this.history().length.toString()).fontColor(this.muted()).fontSize(14)
          SymbolGlyph($r('sys.symbol.chevron_down')).fontSize(13).fontColor([this.muted()]).rotate({angle:this.showHistory?180:0})
        }.width('100%').height(44).focusable(true).accessibilityGroup(true).onClick(()=>{this.showHistory=!this.showHistory;})
      }
      if(this.showHistory){
        ForEach(this.history(),(row:WorkSession)=>{
          Column({space:5}){
            Divider().strokeWidth(0.5).color(this.tint())
            Text(row.title).fontSize(16).fontWeight(FontWeight.Medium).fontColor(this.foreground).width('100%').wordBreak(WordBreak.BREAK_ALL)
            Text(this.date(row)).fontColor(this.muted()).fontSize(13).width('100%')
            Row(){
              if(row.linked){
                Text(row.stale?this.text('需重新关联','Relink required'):this.text('已关联','Linked')).fontSize(13)
                  .fontColor(row.stale?this.danger():this.muted()).layoutWeight(1)
              }else{
                Button(this.text('删除','Delete')).fontSize(14).height(44).backgroundColor(Color.Transparent)
                  .fontColor(this.danger()).onClick(()=>{this.decide('delete',row);})
              }
              Blank()
              Button(this.text('使用此会话','Use session')).fontSize(14).height(44).backgroundColor(this.tint())
                .fontColor(this.link()).onClick(()=>{this.decide('select',row);})
            }.width('100%')
          }.width('100%')
        },(row:WorkSession)=>row.id+'|'+row.updated.toString()+'|'+row.title)
      }
    }.padding({left:16,right:16,top:8,bottom:14}).width('100%').backgroundColor(this.surface).borderRadius(18)
  }
  @Builder private note(field:string,value:string,editable:boolean){
    Column({space:4}){
      Row({space:5}){
        Text(this.fieldTitle(field)).fontSize(16).fontWeight(FontWeight.Medium).fontColor(this.foreground).layoutWeight(1)
        if(editable){
          Button(value?this.text('编辑','Edit'):this.text('添加','Add')).fontColor(this.link()).backgroundColor(Color.Transparent)
            .fontSize(14).height(44).onClick(()=>{this.begin(field,value);})
        }else{
          Text(this.text('负责人可编辑','Owner edits')).fontSize(12).fontColor(this.muted()).height(44)
        }
      }.width('100%')
      Text(value||this.description(field)).fontSize(14).lineHeight(21).fontColor(value?this.foreground:this.muted())
        .wordBreak(WordBreak.BREAK_ALL).width('100%').copyOption(CopyOptions.InApp)
    }.width('100%').padding({left:16,right:16,bottom:16,top:4})
  }
  @Builder private summary(item:WorkSession){
    Column({space:10}){
      Row({space:6}){
        Text(this.text('历史摘要','History summary')).fontSize(16).fontWeight(FontWeight.Medium).fontColor(this.foreground).layoutWeight(1)
        Button(this.text('整理摘要','Summarize')).fontSize(14).height(44).fontColor(this.link()).backgroundColor(Color.Transparent)
          .enabled(item.turns>0).onClick(()=>{this.decide('compact',item);})
      }.width('100%')
      if(item.summary){
        Text(item.summary).fontColor(this.foreground).fontSize(14).lineHeight(21).width('100%').wordBreak(WordBreak.BREAK_ALL)
          .copyOption(CopyOptions.InApp).maxLines(this.expanded?10000:5).textOverflow({overflow:TextOverflow.Ellipsis})
        Button(this.expanded?this.text('收起','Collapse'):this.text('查看全部','Show all')).height(42).fontSize(14)
          .fontColor(this.link()).backgroundColor(Color.Transparent).onClick(()=>{this.expanded=!this.expanded;})
      }else{
        Text(this.text('暂无摘要，整理后会显示在这里。','Longer sessions can be summarized. The original messages remain in chat.'))
          .fontSize(14).fontColor(this.muted()).lineHeight(21).width('100%')
      }
    }.width('100%').padding({left:16,right:16,bottom:16,top:4}).backgroundColor(this.surface).borderRadius(18)
  }
  @Builder private vaultGuide(){
    Column({space:8}){
      Row({space:8}){
        SymbolGlyph($r('sys.symbol.lock')).fontSize(17).fontColor([this.link()])
        Text(this.text('电脑密码箱','Password vault')).fontSize(16).fontColor(this.foreground).fontWeight(FontWeight.Medium).layoutWeight(1)
        Button(this.showVaultHelp?this.text('收起','Hide'):this.text('如何使用','How to use'))
          .fontSize(14).height(44).backgroundColor(Color.Transparent).fontColor(this.link())
          .onClick(()=>{this.showVaultHelp=!this.showVaultHelp;})
      }.width('100%')
      Text(this.text('密码只在电脑上填写。请勿发到聊天或写入记忆。','Passwords stay on your computer. Keep them out of chats and notes.'))
        .fontSize(13).lineHeight(20).fontColor(this.muted()).width('100%')
      if(this.showVaultHelp){
        Text(this.text('在电脑上打开与 '+this.name()+' 的私信，点头像进入「密码」。保存网站和账号别名，在电脑弹窗中授权。','On your computer, open your chat with '+this.name()+'. Tap the avatar and open Passwords. Save the site and an alias, then authorize this agent.'))
          .fontSize(14).lineHeight(21).fontColor(this.foreground).width('100%')
        Text(this.text('在同一私信、电脑和项目中用别名发消息，例如「用工作邮箱登录」。只在对应网站填入，提交前请亲自核对。','Use the same chat, computer and project. Say “Sign in with Work email” using the exact alias. Check the matching site before submitting.'))
          .fontSize(14).lineHeight(21).fontColor(this.foreground).width('100%')
      }
    }.alignItems(HorizontalAlign.Start).width('100%').backgroundColor(this.surface).padding({left:16,right:16,top:4,bottom:14}).borderRadius(18)
  }
  build(){
    Column({space:12}){
      if(!this.editor){this.chooser()}
      if(this.section==='vault'&&!this.editor){
        if(!this.group){this.vaultGuide()}
        else{
          Column({space:12}){
            SymbolGlyph($r('sys.symbol.lock')).fontSize(26).fontColor([this.link()])
            Text(this.text('请在智能体私信中管理密码','Manage passwords in a private chat')).fontColor(this.foreground).fontSize(16).fontWeight(FontWeight.Medium)
            Text(this.text('群成员无法查看你的账号和密码。','Your accounts and passwords are private.')).fontColor(this.muted()).fontSize(14)
          }.padding(24).backgroundColor(this.surface).borderRadius(18).width('100%')
        }
      }else{
      if(this.issue){
        Column({space:6}){
          Text(this.issue).fontColor(this.danger()).fontSize(14).lineHeight(20).width('100%')
          if(this.editor){
            Text(this.text('如需保留修改，请先复制草稿。刷新后将显示最新内容。','Copy your draft before refreshing to load the latest version.'))
              .fontColor(this.muted()).fontSize(13).width('100%')
            Button(this.text('重新核对','Refresh')).height(44).fontColor(this.link()).backgroundColor(this.tint()).onClick(()=>{this.request();})
          }
        }.width('100%').padding(14).backgroundColor(this.surface).borderRadius(16)
      }
      if(this.loading){LoadingProgress().color(this.link()).height(32).width(32)}
      if(this.editor){this.edit()}
      else if(this.page&&this.current()&&!this.stale){
        Column({space:12}){
          if(this.section==='sessions'){
            this.mainSession(this.current()!)
          Button(this.group?this.text('群协作与自动审批','Handoffs & approvals'):this.text('自动审批','Auto-approval'))
            .fontSize(15).fontColor(this.link()).backgroundColor(this.surface).width('100%').height(48)
            .borderRadius(16).onClick(()=>{this.onManage();})
          }else{
          this.summary(this.current()!)
          Column(){
            this.note('notes',this.current()!.notes,true)
            if(this.group||this.page!.canEditShared||!!this.page!.sharedNotes){
              Divider().strokeWidth(0.5).color(this.tint())
              this.note('sharedNotes',this.page!.sharedNotes,this.page!.canEditShared===true)
            }
            if(!this.group&&this.page!.canEditPersonal){
              Divider().strokeWidth(0.5).color(this.tint())
              this.note('personalNotes',this.page!.personalNotes,true)
            }
          }.width('100%').backgroundColor(this.surface).borderRadius(18)
          }
        }.width('100%').enabled(!this.busy())
      }
      }
    }.width('100%')
  }
}
