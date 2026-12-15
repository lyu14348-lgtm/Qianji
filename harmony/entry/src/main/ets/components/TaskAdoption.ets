import { util } from '@kit.ArkTS';
import { NativeApi } from '../lib/Api';
import { LocalStore } from '../lib/LocalStore';
import { AdoptionOverview, AdoptionCandidate, AdoptionBody, AdoptionHistory, Ok } from '../lib/Models';
@Component
export struct NativeTaskAdoption {
  api:NativeApi=new NativeApi(new LocalStore());
  channelId:string='';
  language:string='zh-CN';
  foreground:string='#17253B';
  surface:string='#DFFFFFFF';
  accent:string='#247BFF';
  @State private data:AdoptionOverview={policyVersion:0,enabled:false,canManage:false,agreement:null,candidates:[],more:false,history:[]};
  @State private selected:AdoptionCandidate|undefined=undefined;
  @State private goal:string='';
  @State private checkpoint:string='';
  @State private reason:string='';
  @State private confirmed:boolean=false;
  @State private selectedPolicy:number=0;
  @State private busy:boolean=false;
  @State private error:string='';
  private active:boolean=false;
  private timer:number=-1;
  private requestId:string='';
  private label(zh:string,en:string):string{return this.language==='en'?en:zh;}
  private async load():Promise<void>{const next=await this.api.json<AdoptionOverview>('/channels/'+this.channelId+'/task-adoptions');if(this.active)this.data=next;}
  aboutToAppear():void{this.active=true;this.load().catch((e:Error)=>{if(this.active)this.error=e.message;});this.timer=setInterval(()=>{if(!this.busy)this.load().catch((e:Error)=>{if(this.active)this.error=e.message;});},5000);}
  aboutToDisappear():void{this.active=false;if(this.timer>=0)clearInterval(this.timer);}
  private choose(task:AdoptionCandidate):void{this.selected=task;this.goal=task.goal;this.checkpoint=task.checkpoint;this.reason='';this.confirmed=false;this.selectedPolicy=this.data.policyVersion;this.requestId='';this.error='';}
  private stale():boolean{return !!this.selected&&(this.selectedPolicy!==this.data.policyVersion||!this.data.candidates.some((task:AdoptionCandidate)=>task.id===this.selected!.id&&task.version===this.selected!.version&&task.eligible));}
  private async adopt():Promise<void>{
    if(this.busy||!this.selected||this.stale()||!this.confirmed)return;
    this.busy=true;this.error='';if(!this.requestId)this.requestId=util.generateRandomUUID(true);
    const body:AdoptionBody={version:this.selected.version,policyVersion:this.selectedPolicy,requestId:this.requestId,goal:this.goal,checkpoint:this.checkpoint,reason:this.reason,confirm:this.confirmed};
    try{await this.api.json<Ok>('/tasks/'+this.selected.id+'/adopt','POST',body);if(this.active){this.selected=undefined;this.requestId='';await this.load();}}
    catch(error){if(this.active)this.error=(error as Error).message;}finally{if(this.active)this.busy=false;}
  }
  private why(text:string|null):string {
    if(!text||this.language!=='en')return text||'';
    if(text==='请先启用尚未到期的协作约定')return 'Enable an unexpired collaboration agreement first.';
    if(text==='仅可采纳旧约定下的项目工作任务')return 'Only project work from an older agreement can be adopted.';
    if(text==='任务尚未安全暂停，或已经结束')return 'The task has not safely paused, or has already ended.';
    if(text==='原负责成员不在新版约定内')return 'The original agent is not in the current agreement.';
    if(text==='原任务或求助成员尚有运行未确认停止')return 'The original task or its helpers still have an unconfirmed active run.';
    if(text==='你没有原执行电脑的操作权限')return 'You lack operation permission for the original computer.';
    if(text==='新版约定的任务或调用预算不足')return 'The current agreement has insufficient task or turn budget.';
    if(text==='仅项目群管理者可采纳旧任务')return 'Only project group managers may adopt old tasks.';
    if(text==='旧协作任务不存在')return 'The old collaboration task does not exist.';
    if(text==='请核对新目标、已有进度、采纳原因和版本后确认')return 'Review the new goal, progress, reason and versions before confirming.';
    if(text==='请求编号已用于不同的采纳决定')return 'This request ID was already used for a different adoption decision.';
    if(text==='任务或协作约定已更新，请重新核对')return 'The task or collaboration agreement changed. Review it again.';
    if(text==='目标、进度和约定约束合计过长，请精简后再提交')return 'The combined goal, progress and constraints are too long. Shorten them before submitting.';
    if(text==='无法访问此会话')return 'This conversation is unavailable.';
    if(text==='只有群主可以设置自动协作')return 'Only project group managers may authorize collaboration.';
    return text;
  }
  build(){
    Column({space:16}){
      Text(this.label('先核对已完成的工作和剩余目标。恢复后会沿用原来的电脑、文件夹和任务依赖，并重新检查权限、模型和额度。','Review progress and the remaining goal before adopting safely stopped work. The original location and dependencies remain; permissions, models and quota are checked again.')).fontSize(14).fontColor(this.foreground==='#F0F4FC'?'#B5C4DB':'#53667E')
      if(this.error){Text(this.why(this.error)).fontColor(this.foreground==='#F0F4FC'?'#FFA8AE':'#AE2943')}
      Text(this.label('当前约定版本 ','Current agreement: ')+this.data.policyVersion.toString()).fontColor(this.foreground).fontWeight(FontWeight.Bold)
      if(this.data.agreement){Column({space:8}){Text(this.data.agreement.goal).fontColor(this.foreground);Text(this.data.agreement.constraints).fontColor(this.foreground==='#F0F4FC'?'#B5C4DB':'#53667E');Text(this.data.agreement.acceptance).fontColor(this.foreground==='#F0F4FC'?'#B5C4DB':'#53667E')}.width('100%').padding(16).backgroundColor(this.surface).borderRadius(18).alignItems(HorizontalAlign.Start)}
      if(!this.data.enabled){Text(this.label('请先启用有效的协作约定。','Enable a valid collaboration agreement first.')).fontColor(this.foreground==='#F0F4FC'?'#B5C4DB':'#53667E')}
      if(!this.selected){ForEach(this.data.candidates,(task:AdoptionCandidate)=>{
        Column({space:10}){
          Text(task.title).fontColor(this.foreground).fontWeight(FontWeight.Bold).wordBreak(WordBreak.BREAK_ALL)
          Text(this.label('原约定版本 ','Original agreement: ')+task.fromPolicyVersion.toString()).fontSize(12).fontColor(this.foreground==='#F0F4FC'?'#B5C4DB':'#53667E')
          Text(task.location?task.location.device_name+' · '+task.location.workspace_name:this.label('还没有指定执行电脑','Execution location not yet assigned')).fontSize(12).fontColor(this.foreground==='#F0F4FC'?'#B5C4DB':'#53667E')
          if(task.reason){Text(this.why(task.reason)).fontColor(this.foreground==='#F0F4FC'?'#B5C4DB':'#53667E').fontSize(13)}
          if(this.data.canManage){Button(this.label('核对并恢复','Review and resume')).enabled(!this.busy&&task.eligible).backgroundColor(this.accent).onClick(()=>{this.choose(task);})}
        }.width('100%').padding(16).backgroundColor(this.surface).borderRadius(20).alignItems(HorizontalAlign.Start)
      },(task:AdoptionCandidate)=>task.id)}
      if(!this.data.candidates.length){Text(this.label('没有需要恢复的旧任务。','No earlier tasks to resume.')).fontColor(this.foreground==='#F0F4FC'?'#B5C4DB':'#53667E')}
      if(this.data.more){Text(this.label('本页显示前100项，处理后刷新可查看其余任务。','Showing the first 100 tasks. Process them and refresh to see the remainder.')).fontColor(this.foreground==='#F0F4FC'?'#B5C4DB':'#53667E').fontSize(12)}
      if(this.selected){
        Column({space:12}){
          Text(this.selected.title).fontColor(this.foreground).fontWeight(FontWeight.Bold)
          Text(this.label('核对后继续执行的目标','Reviewed goal to continue')).fontColor(this.foreground)
          TextArea({text:this.goal}).fontColor(this.foreground).placeholderColor(this.foreground==='#F0F4FC'?'#B5C4DB':'#53667E').backgroundColor(this.surface).height(150).maxLength(12000).enabled(!this.busy).onChange((value:string)=>{this.goal=value;this.requestId='';})
          Text(this.label('已核对的进度与成果位置','Reviewed progress and artifact locations')).fontColor(this.foreground)
          TextArea({text:this.checkpoint}).fontColor(this.foreground).placeholderColor(this.foreground==='#F0F4FC'?'#B5C4DB':'#53667E').backgroundColor(this.surface).height(120).maxLength(6000).enabled(!this.busy).onChange((value:string)=>{this.checkpoint=value;this.requestId='';})
          Text(this.label('纳入新约定的原因','Reason for adopting the task')).fontColor(this.foreground)
          TextArea({text:this.reason}).fontColor(this.foreground).placeholderColor(this.foreground==='#F0F4FC'?'#B5C4DB':'#53667E').backgroundColor(this.surface).height(90).maxLength(1000).enabled(!this.busy).onChange((value:string)=>{this.reason=value;this.requestId='';})
          Row({space:12}){Toggle({type:ToggleType.Checkbox,isOn:this.confirmed}).enabled(!this.busy).onChange((value:boolean)=>{this.confirmed=value;});Text(this.label('我已核对当前约定和任务进度。恢复任务后仍需验收成果。','I reviewed the current agreement and progress. This does not certify completed work.')).layoutWeight(1).fontSize(13).fontColor(this.foreground)}
          if(this.stale()){Text(this.label('任务或约定已变化，请重新选择并核对。','The task or agreement changed. Select and review it again.')).fontColor(this.foreground==='#F0F4FC'?'#FFA8AE':'#AE2943')}
          Button(this.label('按当前约定恢复任务','Resume under current terms')).enabled(!this.busy&&this.confirmed&&!this.stale()&&!!this.goal.trim()&&!!this.checkpoint.trim()&&!!this.reason.trim()).backgroundColor(this.accent).onClick(()=>{this.adopt();})
          Button(this.label('取消','Cancel')).enabled(!this.busy).onClick(()=>{this.selected=undefined;})
        }.width('100%').padding(16).backgroundColor(this.surface).borderRadius(20).alignItems(HorizontalAlign.Start)
      }
      if(this.data.history.length){Text(this.label('旧任务恢复记录','Task adoption history')).fontColor(this.foreground).fontWeight(FontWeight.Bold)}
      ForEach(this.data.history,(entry:AdoptionHistory)=>{Text(entry.from_policy_version.toString()+' → '+entry.to_policy_version.toString()+' · '+entry.reason+' · '+new Date(entry.created).toLocaleString()).fontColor(this.foreground==='#F0F4FC'?'#B5C4DB':'#53667E').fontSize(12)},(entry:AdoptionHistory)=>entry.id)
    }.width('100%').alignItems(HorizontalAlign.Start)
  }
}
