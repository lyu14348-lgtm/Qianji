import { FriendAction } from '../lib/Models';
import {NativeApi} from '../lib/Api';
import {LocalStore} from '../lib/LocalStore';
import {OperationSummary,operationLabel,operationTarget} from '../lib/OperationSummary';
import { approvalExplanation } from '../lib/SessionPolicy';
interface HistoryNotice {key:string;type:string;status:string;body:string;channel_id:string;sender_id:string;sender_name?:string;is_read:number;created:string;device_name?:string;workspace_name?:string;summary?:OperationSummary;resolved?:boolean;approvalReason?:string;autoApproved?:boolean;}
interface HistoryPage {items:HistoryNotice[];next:string|null;unread:number;}
interface ReadBody {keys:string[];}
interface AllReadBody {all:boolean;}
interface Ok {ok:boolean;}
interface ReadResult { unread:number; marked:number; }
class HistoryDataSource implements IDataSource {
 private rows:HistoryNotice[]=[];
 private listeners:DataChangeListener[]=[];
 totalCount():number{return this.rows.length;}
 getData(index:number):HistoryNotice{return this.rows[index];}
 registerDataChangeListener(listener:DataChangeListener):void{
   if(!this.listeners.includes(listener))this.listeners.push(listener);
 }
 unregisterDataChangeListener(listener:DataChangeListener):void{
   const index=this.listeners.indexOf(listener);
   if(index>=0)this.listeners.splice(index,1);
 }
 replace(rows:HistoryNotice[]):void{
   this.rows=rows;
   this.listeners.forEach((listener:DataChangeListener)=>listener.onDataReloaded());
 }
}
@Component
export struct NativeNotificationHistory {
 api:NativeApi=new NativeApi(new LocalStore());
 language:string='zh-CN';foreground:string='#17253B';surface:string='#DFFFFFFF';accent:string='#247BFF';
 onConversation:(id:string)=>void=()=>{};
 onSettings:(id:string)=>void=()=>{};
 onReview:(key:string)=>void=()=>{};
 onChanged:()=>void=()=>{};
 @Link showDetail:boolean;
 @Prop pendingCount:number=0;
 @Prop offerSystemAlerts:boolean=false;
 onPhoneSettings:()=>void=()=>{};
 private history:HistoryDataSource=new HistoryDataSource();
 @State private items:HistoryNotice[]=[];
 @State private next:string='';
 @State private unread:number=0;
 @State private filter:string='all';
 @State private selected:HistoryNotice|undefined=undefined;
 @State private error:string='';
 @State private busy:boolean=false;
 @State private loading:boolean=true;
 @State private technical:boolean=false;
 private active:boolean=false;
 private timer:number=-1;
 private limit:number=30;
 private revision:number=0;
 private polling:boolean=false;
 private text(zh:string,en:string):string{return this.language==='en'?en:zh;}
 private dark():boolean{return this.foreground==='#F0F4FC';}
 private muted():string{return this.dark()?'#B5C4DB':'#53667E';}
 private link():string{return this.dark()?'#A6C9FF':'#155FBC';}
 private tint():string{return this.dark()?'#304866':'#E7F0FF';}
 private pending(n:HistoryNotice):boolean{return !n.resolved&&(n.status==='pending'||n.status==='grant_requested');}
 private title(n:HistoryNotice):string{
   if(n.type==='friend')return this.text('好友申请','Friend request');
   if(n.type==='access')return this.text('电脑权限','Computer access');
   return n.body==='MCP'?this.text('浏览器与软件','Browser & software'):this.text('运行命令','Run a command');
 }
 private status(n:HistoryNotice):string{
   if(n.resolved&&n.status==='pending')return this.text('已失效','Expired');
   switch(n.status){
     case 'pending':return n.type==='friend'?this.text('待处理','Pending'):this.text('待审批','Awaiting approval');
     case 'accepted':return this.text('已同意','Accepted');
     case 'approved':return this.text('已批准','Approved');
     case 'running':return this.text('正在执行','Running');
     case 'completed':return this.text('已完成','Completed');
     case 'failed':return this.text('执行失败','Failed');
     case 'rejected':
     case 'denied':return this.text('已拒绝','Declined');
     case 'cancelled':return this.text('已取消','Cancelled');
     case 'expired':return this.text('已过期','Expired');
     case 'grant_closed':return this.text('已处理','Resolved');
     case 'grant_requested':return this.text('待审批','Awaiting approval');
     case 'grant_approved':return this.text('已授权','Approved');
     case 'grant_revoked':
     case 'workspace_revoked':return this.text('已撤销','Revoked');
     default:return this.text('已处理','Resolved');
   }
 }
 private context(n:HistoryNotice):string{
   if(n.type==='friend')return n.sender_name||n.body;
   return [n.sender_name||'',n.device_name||'',n.workspace_name||''].filter((s:string)=>!!s).join(' · ')||this.title(n);
 }
 private date(n:HistoryNotice):string{return new Date(n.created).toLocaleString(this.language==='en'?'en-SG':'zh-CN',{month:'short',day:'numeric',hour:'2-digit',minute:'2-digit'});}
 private matches(n:HistoryNotice):boolean{
   return ['friend','access','operation'].includes(n.type)&&(this.filter==='all'||(this.filter==='read'?!!n.is_read:!n.is_read));
 }
 private replaceItems(items:HistoryNotice[]):void{
   this.items=items;
   this.history.replace(items);
 }
 private async load():Promise<void>{
   const request=++this.revision;
   try{
     const path='/notification-history?filter='+this.filter;
     let p=await this.api.json<HistoryPage>(path);
     let items=p.items.filter((n:HistoryNotice)=>this.matches(n));
     while(this.active&&this.revision===request&&p.next&&items.length<this.limit){
       p=await this.api.json<HistoryPage>(path+'&before='+encodeURIComponent(p.next));
       items=items.concat(p.items.filter((n:HistoryNotice)=>this.matches(n)));
     }
     if(!this.active||this.revision!==request)return;
     this.replaceItems(items);this.next=p.next||'';this.unread=p.unread;this.loading=false;
     const current=this.selected;
     if(current&&this.showDetail){
       const detail=await this.api.json<HistoryPage>('/notification-history?key='+encodeURIComponent(current.key));
       if(this.active&&request===this.revision&&this.selected?.key===current.key){
         this.selected=detail.items[0];if(!this.selected)this.showDetail=false;
       }
     }
     if(this.active&&this.revision===request)this.error='';
   }catch(e){if(this.active&&request===this.revision){this.error=(e as Error).message;this.loading=false;}}
 }
 private async poll():Promise<void>{
   if(this.busy||this.polling)return;
   this.polling=true;
   try{await this.load();}finally{this.polling=false;}
 }
 aboutToAppear():void{this.active=true;this.poll();this.timer=setInterval(()=>{this.poll();},5000);}
 aboutToDisappear():void{this.active=false;this.revision++;if(this.timer>=0)clearInterval(this.timer);}
 private changeFilter(value:string):void{
   if(this.filter===value||this.busy)return;
   this.filter=value;this.limit=30;this.replaceItems([]);this.next='';this.loading=true;this.load();
 }
 private async open(n:HistoryNotice):Promise<void>{
   if(this.busy)return;
   this.selected=n;this.technical=false;this.showDetail=true;this.error='';
   if(n.is_read)return;
   this.busy=true;this.revision++;
   try{
     const body:ReadBody={keys:[n.key]};
     await this.api.json<Ok>('/notification-history/read','POST',body);
     if(this.active){this.onChanged();await this.load();}
   }catch(e){if(this.active)this.error=(e as Error).message;}
   finally{if(this.active)this.busy=false;}
 }
 private async markAll():Promise<void>{
   if(this.busy||!this.unread)return;
   this.busy=true;this.revision++;
   try{
     const body:AllReadBody={all:true};
     const result=await this.api.json<ReadResult>('/notification-history/read-all','POST',body);
     if(!this.active)return;
     this.unread=result.unread;this.onChanged();
     this.getUIContext().getPromptAction().showToast({message:this.text('已标为已读，待处理申请仍保留','Marked as read. Pending requests are still available.')});
     await this.load();
   }catch(e){if(this.active)this.error=(e as Error).message;}
   finally{if(this.active)this.busy=false;}
 }
 private async friend(n:HistoryNotice,action:string):Promise<void>{
   if(this.busy||n.type!=='friend'||!this.pending(n)||!n.key.startsWith('friend:'))return;
   this.busy=true;this.revision++;
   try{
     const body:FriendAction={action};
     await this.api.json<Ok>('/friends/requests/'+encodeURIComponent(n.key.slice(7)),'PATCH',body);
     if(this.active){this.onChanged();await this.load();}
   }catch(e){if(this.active){await this.load();this.error=(e as Error).message;}}
   finally{if(this.active)this.busy=false;}
 }
 @Builder private symbol(n:HistoryNotice){
   Stack(){
     if(n.type==='friend'){SymbolGlyph($r('sys.symbol.person_badge_plus')).fontSize(23).fontColor([this.link()])}
     else if(n.type==='access'){SymbolGlyph($r('sys.symbol.checkmark_shield')).fontSize(23).fontColor([this.link()])}
     else{SymbolGlyph($r('sys.symbol.desktop')).fontSize(23).fontColor([this.link()])}
   }.width(44).height(44).backgroundColor(this.tint()).borderRadius(15)
 }
 @Builder private readLabel(n:HistoryNotice){
   Text(n.is_read?this.text('已读','Read'):this.text('未读','Unread')).fontSize(12)
     .fontWeight(n.is_read?FontWeight.Regular:FontWeight.Medium).fontColor(n.is_read?this.muted():this.link())
     .padding({left:9,right:9,top:4,bottom:4}).backgroundColor(n.is_read?Color.Transparent:this.tint()).borderRadius(14)
 }
 @Builder private fact(zh:string,en:string,value:string){
   Row({space:16}){
     Text(this.text(zh,en)).fontSize(14).fontColor(this.muted())
     Text(value).fontSize(15).fontColor(this.foreground).layoutWeight(1).textAlign(TextAlign.End).wordBreak(WordBreak.BREAK_ALL)
   }.width('100%').padding({top:14,bottom:14})
 }
 @Builder private detail(n:HistoryNotice){
   Row({space:8}){
     Button(){SymbolGlyph($r('sys.symbol.chevron_left')).fontSize(21).fontColor([this.link()])}
       .width(44).height(44).backgroundColor(Color.Transparent).accessibilityText(this.text('返回通知','Back to notifications'))
       .onClick(()=>{this.showDetail=false;this.selected=undefined;this.technical=false;})
     Text(this.text('通知详情','Notification details')).fontSize(20).fontWeight(FontWeight.Bold).fontColor(this.foreground).layoutWeight(1)
     this.readLabel(n)
   }.width('100%').padding({top:14,bottom:8})
   Scroll(){Column({space:16}){
     Row({space:12}){
       this.symbol(n)
       Column({space:6}){
         Text(this.title(n)).fontSize(20).fontWeight(FontWeight.Bold).fontColor(this.foreground).width('100%')
         Text(this.date(n)).fontSize(13).fontColor(this.muted()).width('100%')
       }.layoutWeight(1)
     }.width('100%')
     Column(){
       if(n.sender_name||n.type==='friend'){this.fact('来自','From',n.sender_name||n.body)}
       this.fact('处理状态','Status',this.status(n))
       if(n.autoApproved===true){this.fact('审批方式','Approval',this.text('已自动批准','Auto-approved'))}
       if(approvalExplanation(n.approvalReason||'',this.language)){
         this.fact('审批原因','Approval reason',approvalExplanation(n.approvalReason||'',this.language))
       }
        if(n.summary){
          this.fact('操作','Action',operationLabel(n.summary,this.language))
          this.fact('目标','Target',operationTarget(n.summary))
        }
       if(n.device_name){this.fact('执行设备','Computer',n.device_name)}
       if(n.workspace_name){this.fact('项目文件夹','Project folder',n.workspace_name)}
     }.width('100%').padding({left:18,right:18,top:4,bottom:4}).backgroundColor(this.surface).borderRadius(18)
     if(this.pending(n)&&n.type==='friend'){
       Row({space:12}){
         Button(this.text('拒绝','Decline')).height(48).layoutWeight(1).backgroundColor(this.surface).fontColor(this.foreground).borderRadius(16)
           .enabled(!this.busy).onClick(()=>{this.friend(n,'reject');})
         Button(this.text('接受','Accept')).height(48).layoutWeight(1).backgroundColor(this.accent).fontColor(Color.White).borderRadius(16)
           .enabled(!this.busy).onClick(()=>{this.friend(n,'accept');})
       }.width('100%')
     }else if(this.pending(n)){
       Button(this.text('查看并审批','Review and decide')).width('100%').height(48).backgroundColor(this.accent).fontColor(Color.White)
         .borderRadius(16).enabled(!this.busy).onClick(()=>{this.onReview(n.key);})
     }
     if(n.summary){
       Column({space:10}){
         Row(){
           Text(this.text('查看技术详情','Technical details')).fontSize(14).fontColor(this.muted()).layoutWeight(1)
           if(this.technical){SymbolGlyph($r('sys.symbol.chevron_down')).fontSize(14).fontColor([this.muted()])}
           else{SymbolGlyph($r('sys.symbol.chevron_right')).fontSize(14).fontColor([this.muted()])}
         }.width('100%').height(48).accessibilityGroup(true).focusable(true).onClick(()=>{this.technical=!this.technical;})
         if(this.technical){Text(JSON.stringify(n.summary,null,2)).fontSize(12).fontFamily('monospace').fontColor(this.foreground).width('100%').wordBreak(WordBreak.BREAK_ALL).copyOption(CopyOptions.InApp)}
       }.width('100%').padding({left:18,right:18,bottom:this.technical?18:0}).backgroundColor(this.surface).borderRadius(16)
     }
     if(n.channel_id||n.type==='friend'){
       Button(n.channel_id?this.text('查看相关会话','Open conversation'):this.text('查看好友与申请','Friends & requests')).fontSize(15)
         .height(44).fontColor(this.link()).backgroundColor(Color.Transparent).onClick(()=>{if(n.channel_id)this.onConversation(n.channel_id);else this.onSettings('friends');})
     }
   }.padding({bottom:24}).width('100%').alignItems(HorizontalAlign.Start)}.align(Alignment.TopStart).width('100%').layoutWeight(1)
 }
 @Builder private tab(value:string,title:string){
   Button(title).fontSize(14).fontWeight(this.filter===value?FontWeight.Medium:FontWeight.Regular)
     .height(44).layoutWeight(1).fontColor(this.filter===value?this.link():this.muted())
     .backgroundColor(this.filter===value?this.surface:Color.Transparent).borderRadius(13).enabled(!this.busy)
     .onClick(()=>{this.changeFilter(value);})
 }
 @Builder private header(){
   Row({space:8}){
     Text(this.text('通知','Notifications')).fontSize(this.language==='en'?23:28).fontWeight(FontWeight.Bold).fontColor(this.foreground)
       .layoutWeight(1).maxLines(1).minFontSize(18).maxFontSize(this.language==='en'?23:28)
     Button(){
       Row({space:5}){
         SymbolGlyph($r('sys.symbol.checkmark_circle')).fontSize(17).fontColor([this.unread?this.link():this.muted()])
         Text(this.unread?this.text('全部标为已读','Mark all read'):this.text('全部已读','All read')).fontSize(14)
           .fontColor(this.unread?this.link():this.muted())
       }
     }.height(44).padding({left:8,right:6}).backgroundColor(Color.Transparent)
       .enabled(!this.busy&&this.unread>0).onClick(()=>{this.markAll();})
   }.width('100%').padding({left:4,right:0,top:16})
   Row({space:2}){
     this.tab('all',this.text('全部','All'))
     this.tab('unread',this.text('未读','Unread')+(this.unread?' '+(this.unread>99?'99+':this.unread.toString()):''))
     this.tab('read',this.text('已读','Read'))
   }.padding(4).width('100%').borderRadius(16).backgroundColor(this.dark()?'#19283E':'#DBE6F7')
   if(this.offerSystemAlerts&&this.filter==='all'){
     Row({space:10}){
       SymbolGlyph($r('sys.symbol.bell')).fontSize(18).fontColor([this.link()])
       Text(this.text('开启系统通知','Enable system notifications')).fontSize(15).fontColor(this.link()).layoutWeight(1)
       SymbolGlyph($r('sys.symbol.chevron_right')).fontSize(13).fontColor([this.muted()])
     }.width('100%').constraintSize({minHeight:48}).padding({left:14,right:14,top:8,bottom:8})
       .borderRadius(14).backgroundColor(this.surface).accessibilityGroup(true).focusable(true)
       .onClick(()=>{this.onPhoneSettings();})
   }
   if(this.pendingCount>0&&this.filter==='all'&&
     !(this.pendingCount===1&&this.items.length>0&&this.items[0].type!=='friend'&&this.pending(this.items[0]))){
     Row({space:12}){
       SymbolGlyph($r('sys.symbol.clock')).fontSize(20).fontColor([this.link()])
       Text(this.pendingCount.toString()+this.text(' 项电脑请求待审批',' computer requests pending')).fontSize(14).fontWeight(FontWeight.Medium)
         .fontColor(this.link()).layoutWeight(1)
       SymbolGlyph($r('sys.symbol.chevron_right')).fontSize(14).fontColor([this.link()])
     }.padding({left:16,right:16,top:14,bottom:14}).width('100%').constraintSize({minHeight:48}).borderRadius(16).backgroundColor(this.tint())
       .accessibilityGroup(true).focusable(true).onClick(()=>{this.onSettings('computer-approvals');})
   }
 }
 @Builder private entry(n:HistoryNotice){
   Row({space:12}){
     this.symbol(n)
     Column({space:6}){
       Row({space:4}){
         Text(n.summary?operationLabel(n.summary,this.language):this.title(n)).fontSize(16).fontWeight(n.is_read?FontWeight.Medium:FontWeight.Bold).fontColor(this.foreground).layoutWeight(1)
         this.readLabel(n)
       }.width('100%')
       Text(this.context(n)).fontSize(14).fontColor(this.muted()).wordBreak(WordBreak.BREAK_ALL).maxLines(2).textOverflow({overflow:TextOverflow.Ellipsis}).width('100%')
       Row({space:8}){
         Text((n.autoApproved===true?this.text('自动审批 · ','Auto · '):'')+this.status(n)).fontColor(this.pending(n)?this.link():this.muted()).fontSize(12).layoutWeight(1)
         Text(this.date(n)).fontSize(12).fontColor(this.muted())
       }.width('100%')
     }.layoutWeight(1).alignItems(HorizontalAlign.Start)
   }.padding(16).backgroundColor(this.surface).borderRadius(18).width('100%')
     .focusable(true).accessibilityGroup(true).onClick(()=>{this.open(n);})
 }
 @Builder private empty(){
   Column({space:14}){
     SymbolGlyph($r('sys.symbol.bell')).fontSize(34).fontColor([this.link()])
     Text(this.filter==='all'?this.text('暂时没有通知','No notifications yet'):this.filter==='read'?this.text('还没有已读通知','No read notifications yet'):this.text('没有未读通知','You’re all caught up'))
       .fontSize(17).fontWeight(FontWeight.Medium).fontColor(this.foreground)
     Text(this.filter==='unread'?this.text('已读请求仍可在「全部」中处理。','You can review read requests in All.'):this.text('好友申请和电脑审批会出现在这里。','Friend and computer requests appear here.'))
       .fontSize(14).fontColor(this.muted()).textAlign(TextAlign.Center)
   }.padding({top:52,bottom:30}).width('100%')
 }
 build(){
   Column({space:14}){
     if(this.showDetail&&this.selected){
       ForEach([this.selected],(n:HistoryNotice)=>{this.detail(n)},(n:HistoryNotice)=>n.key+n.status+n.is_read.toString()+(n.resolved?'closed':'open'))
     }else{
       this.header()
       if(this.loading){
         LoadingProgress().width(42).height(42).color(this.accent).alignSelf(ItemAlign.Center)
       }else if(!this.items.length&&!this.error){
         this.empty()
       }else{
         List({space:10}){
           LazyForEach(this.history,(n:HistoryNotice)=>{ListItem(){this.entry(n)}},(n:HistoryNotice)=>n.key+n.status+n.is_read.toString()+(n.resolved?'closed':'open')+this.context(n))
           if(this.next){ListItem(){
             Button(this.text('加载更早通知','Load earlier notifications')).fontSize(14).fontColor(this.link())
               .height(48).backgroundColor(Color.Transparent).width('100%').onClick(()=>{this.limit=this.items.length+30;this.load();})
           }}
         }.layoutWeight(1).width('100%')
       }
     }
     if(this.error){Text(this.error).fontSize(13).fontColor(this.dark()?'#FFA8AE':'#BC2940').width('100%')}
   }.width('100%').height('100%').alignItems(HorizontalAlign.Start)
 }
}
