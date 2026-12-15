import {NativeApi} from '../lib/Api';
import {LocalStore} from '../lib/LocalStore';
import {NativeVerificationWorkspace,VerificationCheck,VerificationPermissionBody} from '../lib/Models';
export function verificationStateLabel(state:string,language:string):string {
 const english=language==='en';
 if(state==='pending')return english?'Waiting for the task to finish':'等待任务完成';
 if(state==='running')return english?'Independent checks running':'正在检查成果';
 if(state==='passed')return english?'Configured checks passed':'指定检查已通过';
 if(state==='failed')return english?'Configured checks failed':'指定检查未通过';
 if(state==='unavailable')return english?'Verification unavailable':'暂时无法检查';
 if(state==='aborted')return english?'Verification stopped':'核验已停止';
 if(state==='unknown')return english?'Verification state unknown':'检查结果待确认';
 if(state==='invalid')return english?'Invalid verification result':'核验结果无效';
 if(state==='stale')return english?'Verification permissions changed':'核验授权已更新';
 return english?'Awaiting review':'等待核验';
}
@Component
export struct NativeVerificationPanel {
 @State private showSetup:boolean=false;
 api:NativeApi=new NativeApi(new LocalStore());channelId:string='';language:string='zh-CN';foreground:string='#17253B';surface:string='#DFFFFFFF';accent:string='#247BFF';
 @State private items:NativeVerificationWorkspace[]=[];@State private busy:boolean=false;@State private error:string='';
 private active:boolean=false;private timer:number=-1;
 private label(zh:string,en:string):string{return this.language==='en'?en:zh;}
 private async load():Promise<void>{const items=await this.api.json<NativeVerificationWorkspace[]>('/channels/'+this.channelId+'/verification');if(this.active)this.items=items;}
 aboutToAppear():void{this.active=true;this.load().catch((e:Error)=>{if(this.active)this.error=e.message;});this.timer=setInterval(()=>{if(!this.busy)this.load().catch((e:Error)=>{if(this.active)this.error=e.message;});},5000);}
 aboutToDisappear():void{this.active=false;if(this.timer>=0)clearInterval(this.timer);}
 private async save(item:NativeVerificationWorkspace,enabled:boolean,autoAccept:boolean):Promise<void>{if(this.busy||!item.profile)return;this.busy=true;this.error='';try{const body:VerificationPermissionBody={version:item.version,profileHash:item.profile.profileHash,enabled,autoAccept};await this.api.json<NativeVerificationWorkspace>('/workspaces/'+item.workspaceId+'/verification','PUT',body);await this.load();}catch(e){if(this.active)this.error=(e as Error).message;}finally{if(this.active)this.busy=false;}}
 build(){Column({space:16}){
  Text(this.label('电脑所有人先设置检查项目。智能体不能自行修改检查命令，也不能自行判定通过。','Computer owners register fixed checks locally. Models cannot supply verification commands or certify success.')).fontColor(this.foreground==='#F0F4FC'?'#B5C4DB':'#53667E').fontSize(14)
  if(this.error){Text(this.error).fontColor(this.foreground==='#F0F4FC'?'#FFA8AE':'#AE2943')}
  ForEach(this.items,(item:NativeVerificationWorkspace)=>{Column({space:12}){
   Text(item.workspaceName).fontColor(this.foreground).fontWeight(FontWeight.Bold)
   Text(item.profile?.name||this.label('尚未登记检查方案','No verification profile registered')).fontColor(this.foreground==='#F0F4FC'?'#B5C4DB':'#53667E')
   if(item.profile){
    Text(this.label('系统会检查一份独立的成果副本。详细记录保存在执行电脑上。','Checks run against a separate artifact snapshot. Raw output stays on the execution computer.')).fontColor(this.foreground==='#F0F4FC'?'#B5C4DB':'#53667E').fontSize(13)
    ForEach(item.profile.checks,(check:VerificationCheck)=>{Text(check.name).fontColor(this.foreground)},(check:VerificationCheck)=>check.id)
    Row({space:12}){Text(this.label('启用自动核验','Enable independent checks')).layoutWeight(1).fontColor(this.foreground);Toggle({type:ToggleType.Switch,isOn:item.enabled}).enabled(item.canManage&&!this.busy).onChange((value:boolean)=>{this.save(item,value,item.autoAccept);})}.width('100%')
    Row({space:12}){Text(this.label('指定检查通过后，自动确认此任务','Automatically accept this task after the configured checks pass')).layoutWeight(1).fontColor(this.foreground);Toggle({type:ToggleType.Switch,isOn:item.autoAccept}).enabled(item.canManage&&item.enabled&&!this.busy).onChange((value:boolean)=>{this.save(item,item.enabled,value);})}.width('100%')
   }else{Text(this.label('请先在这台电脑上设置检查方案，再回到这里启用。','Set up trusted checks on this computer first, then enable them here.')).fontColor(this.foreground==='#F0F4FC'?'#B5C4DB':'#53667E').fontSize(13)}
   if(!item.canManage){Text(this.label('只有这台电脑的所有人可以更改核验授权。','Only this computer’s owner may change verification permissions.')).fontColor(this.foreground==='#F0F4FC'?'#B5C4DB':'#53667E').fontSize(12)}
  }.width('100%').padding(16).backgroundColor(this.surface).borderRadius(20).alignItems(HorizontalAlign.Start)},(item:NativeVerificationWorkspace)=>item.workspaceId+JSON.stringify(item))
  if(!this.items.length){Text(this.label('请在电脑上添加项目文件夹，再回来设置自动检查。','Link a project workspace before configuring checks.')).fontColor(this.foreground==='#F0F4FC'?'#B5C4DB':'#53667E')}
  Button(this.showSetup?this.label('收起设置说明','Hide setup'):this.label('在电脑上设置检查方案','Set up checks on the PC'))
    .width('100%').height(46).fontSize(14).backgroundColor(this.surface).fontColor(this.foreground).onClick(()=>{this.showSetup=!this.showSetup;})
  if(this.showSetup){
  Text(this.label('电脑所有人准备核验配置文件，登记固定程序和可信脚本摘要。该命令只登记配置，不运行项目检查。','The computer owner prepares a profile with fixed programs and trusted script hashes. This command registers it without running project checks.')).fontColor(this.foreground==='#F0F4FC'?'#B5C4DB':'#53667E').fontSize(13)
  Text('npm run runner:verification').copyOption(CopyOptions.LocalDevice).fontColor(this.foreground).wordBreak(WordBreak.BREAK_ALL)
  }
 }.width('100%').alignItems(HorizontalAlign.Start)}
}
