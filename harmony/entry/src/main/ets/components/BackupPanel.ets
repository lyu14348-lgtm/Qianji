import {common} from '@kit.AbilityKit';
import {NativeApi} from '../lib/Api';
import {LocalStore} from '../lib/LocalStore';
import {saveTextFile} from '../lib/Files';
import {BackupState,BackupPolicyBody,BackupDevice,BackupJob,BackupDelivery,BackupNotice,BackupCreateBody,BackupRestoreReceipt,Ok} from '../lib/Models';
@Component
export struct NativeBackupPanel {
 api:NativeApi=new NativeApi(new LocalStore());language:string='zh-CN';foreground:string='#17253B';surface:string='#DFFFFFFF';accent:string='#247BFF';
 @Prop page:string='overview';onNavigate:(page:string)=>void=()=>{};
 @State private data:BackupState={configured:false,keyId:null,version:0,enabled:false,familyDeviceId:null,cloudConfigured:false,cloudEnabled:false,cloudExtraCostAllowed:false,nextDue:0,maxBytes:536870912,busy:false,devices:[],jobs:[],notices:[]};
 @State private backupEnabled:boolean=false;@State private family:string='';@State private cloud:boolean=false;@State private cost:boolean=false;@State private version:number=0;@State private busy:boolean=false;@State private error:string='';
 private active:boolean=false;private timer:number=-1;
 private label(zh:string,en:string):string{return this.language==='en'?en:zh;}
 private stateLabel(state:string):string{
  if(state==='queued')return this.label('等待备份','Queued');if(state==='snapshotting')return this.label('正在加密备份','Encrypting snapshot');if(state==='ready')return this.label('等待异地副本','Awaiting offsite copy');if(state==='confirmed')return this.label('异地副本已校验','Offsite copy verified');if(state==='failed')return this.label('备份失败','Backup failed');if(state==='copying')return this.label('正在传输','Transferring');if(state==='verified')return this.label('已校验','Verified');if(state==='pruned')return this.label('已按保留规则清理','Removed by retention policy');return state;
 }
 private async load(reset:boolean=false):Promise<void>{const next=await this.api.json<BackupState>('/backups');if(!this.active)return;this.data=next;if(reset||!this.version){this.version=next.version;this.backupEnabled=next.enabled;this.family=next.familyDeviceId||'';this.cloud=next.cloudEnabled;this.cost=next.cloudExtraCostAllowed;}}
 aboutToAppear():void{this.active=true;this.load().catch((e:Error)=>{if(this.active)this.error=e.message;});this.timer=setInterval(()=>{this.load().catch(()=>{});},5000);}
 aboutToDisappear():void{this.active=false;if(this.timer>=0)clearInterval(this.timer);}
 private async act(job:()=>Promise<void>):Promise<void>{if(this.busy)return;this.busy=true;this.error='';try{await job();}catch(e){if(this.active)this.error=(e as Error).message;}finally{if(this.active)this.busy=false;}}
 private async save():Promise<void>{const body:BackupPolicyBody={version:this.version,enabled:this.backupEnabled,familyDeviceId:this.family||null,cloudEnabled:this.cloud,cloudExtraCostAllowed:this.cost,costConfirmation:this.cost?'AUTHORIZE_CLOUD_BACKUP_COST':undefined};await this.api.json<BackupState>('/backups','PUT',body);await this.load(true);}
 private async receipt(job:BackupJob):Promise<void>{const value:BackupRestoreReceipt={revision:1,id:job.id,keyId:job.keyId,sha256:job.sha256,bytes:job.bytes,confirmed:job.confirmed};const context=this.getUIContext().getHostContext() as common.UIAbilityContext;if(!context)throw new Error(this.label('请重新打开备份页面再导出','Reopen Backups before exporting.'));await saveTextFile(context,job.id+'.receipt.json',JSON.stringify(value,null,2));}
 private explain(title:string,message:string):void{this.getUIContext().showAlertDialog({title,message,autoCancel:true,confirm:{value:this.label('知道了','Got it'),action:()=>{}}});}
 @Builder private row(zh:string,en:string,value:string,action:()=>void){
  Row({space:12}){Text(this.label(zh,en)).fontColor(this.foreground).fontSize(16).layoutWeight(1).textAlign(TextAlign.Start);Text(value).fontColor(this.foreground==='#F0F4FC'?'#B5C4DB':'#53667E').fontSize(13).constraintSize({maxWidth:'45%'}).wordBreak(WordBreak.BREAK_ALL).textAlign(TextAlign.End);Text('›').fontColor(this.foreground==='#F0F4FC'?'#B5C4DB':'#53667E').fontSize(22)}.width('100%').padding(18).backgroundColor(this.surface).borderRadius(16).onClick(action)
 }
 @Builder private saveButton(){
  Button(this.label('保存设置','Save settings')).width('100%').height(50).backgroundColor(this.accent).fontColor(Color.White).enabled(!this.busy&&this.version===this.data.version).onClick(()=>{this.act(()=>this.save());})
 }
 build(){Column({space:12}){
  if(this.error){Text(this.error).fontColor(this.foreground==='#F0F4FC'?'#FFA8AE':'#AE2943').width('100%').textAlign(TextAlign.Start)}
  if(this.version!==this.data.version){Text(this.label('设置已在其他设备更新，请重新载入。','Settings changed on another device. Reload before saving.')).fontColor(this.foreground==='#F0F4FC'?'#FFA8AE':'#AE2943').width('100%');Button(this.label('重新载入','Reload')).onClick(()=>{this.act(()=>this.load(true));})}
  if(this.page==='overview'){
   Column({space:8}){
    Text(this.data.enabled?this.label('每日备份已开启','Daily backups enabled'):this.label('备份尚未开启','Backups are off')).fontSize(22).fontWeight(FontWeight.Bold).fontColor(this.foreground).width('100%').textAlign(TextAlign.Start)
    Text(this.data.configured?this.label('优先备份到指定电脑，按设置使用云端备用','Computer first, cloud as fallback'):this.label('先准备恢复密钥，再开启备份','Set up recovery keys to enable backups')).fontSize(14).fontColor(this.foreground==='#F0F4FC'?'#B5C4DB':'#53667E').width('100%').textAlign(TextAlign.Start)
   }.padding(20).width('100%').backgroundColor(this.surface).borderRadius(20).alignItems(HorizontalAlign.Start)
   Row(){Text(this.label('每日加密备份','Daily encrypted backups')).layoutWeight(1).fontColor(this.foreground).textAlign(TextAlign.Start);Toggle({type:ToggleType.Switch,isOn:this.backupEnabled}).enabled(!this.busy&&this.data.configured).onChange((value:boolean)=>{this.backupEnabled=value;})}.padding(18).width('100%').backgroundColor(this.surface).borderRadius(16)
   this.row('接收电脑','Backup computer',this.data.devices.find((device:BackupDevice)=>device.id===this.family)?.name||this.label('未选择','Not selected'),()=>{this.onNavigate('computer');})
   this.row('云端备用','Cloud fallback',this.cloud?this.label('已开启','On'):this.label('已关闭','Off'),()=>{this.onNavigate('cloud');})
   this.row('备份记录','Backup history',this.data.jobs.length.toString(),()=>{this.onNavigate('history');})
   this.row('恢复与密钥','Recovery & keys',this.data.configured?this.label('已配置','Configured'):this.label('待配置','Not configured'),()=>{this.onNavigate('recovery');})
   this.saveButton()
   Button(this.label('立即备份','Back up now')).height(48).width('100%').backgroundColor(this.surface).fontColor(this.accent).enabled(!this.busy&&this.data.enabled&&!this.data.busy).onClick(()=>{this.act(async()=>{const body:BackupCreateBody={version:this.data.version};await this.api.json<Ok>('/backups/create','POST',body);await this.load();});})
   this.row('备份规则说明','How backups work','',()=>{this.explain(this.label('备份规则','Backup rules'),this.label('每天新加坡时间 03:00 备份。优先发送到指定电脑，电脑不可用时才使用已授权的云端。每个位置保留 7 份每日备份和 4 份每周备份。读取并核对异地副本后才会显示成功。唯一一份未经校验的副本不会自动清除。','Daily at 03:00 Singapore time. Your chosen computer has priority; authorized cloud storage is a fallback. Keep 7 daily and 4 weekly copies per destination. Success requires a complete read-back verification. Unverified sole copies are never automatically deleted.'));})
  }else if(this.page==='computer'){
   Text(this.label('选择一台你拥有并已配对的电脑','Choose a computer you own and have paired')).fontColor(this.foreground==='#F0F4FC'?'#B5C4DB':'#53667E').fontSize(14).width('100%').textAlign(TextAlign.Start)
   this.row('不选择电脑','No computer',this.family?'':'✓',()=>{if(!this.busy)this.family='';})
   ForEach(this.data.devices,(device:BackupDevice)=>{this.row(device.name,device.name,this.family===device.id?'✓':'',()=>{if(!this.busy)this.family=device.id;})},(device:BackupDevice)=>device.id)
   if(!this.data.devices.length){Text(this.label('暂无可用电脑，请先在电脑端完成配对','No computers yet. Pair one from its desktop first.')).fontColor(this.foreground==='#F0F4FC'?'#B5C4DB':'#53667E').padding({top:32,bottom:32}).width('100%').textAlign(TextAlign.Center)}
   this.row('如何准备接收电脑','Set up a backup computer','',()=>{this.explain(this.label('在电脑端准备','Prepare on the computer'),this.label('请在接收电脑上开启备份接收，选择项目文件夹以外的私人文件夹。手机用于设置和查看备份，完整备份不会保存在手机上。','The computer owner must enable its backup receiver and choose a private directory outside workspaces. Phones configure and review backups; they do not receive the entire platform archive.'));})
   this.saveButton()
  }else if(this.page==='cloud'){
   Row(){Text(this.label('允许云端备用','Allow cloud fallback')).layoutWeight(1).fontColor(this.foreground).textAlign(TextAlign.Start);Toggle({type:ToggleType.Switch,isOn:this.cloud}).enabled(!this.busy&&this.data.cloudConfigured).onChange((value:boolean)=>{this.cloud=value;if(!value)this.cost=false;})}.width('100%').padding(18).backgroundColor(this.surface).borderRadius(16)
   if(!this.data.cloudConfigured){Text(this.label('管理员尚未配置云端目标','The administrator has not configured cloud storage')).fontColor(this.foreground==='#F0F4FC'?'#B5C4DB':'#53667E').width('100%').textAlign(TextAlign.Start)}
   if(this.cloud){Row(){Text(this.label('同意支付云端存储和传输费用','Authorize storage & transfer charges')).layoutWeight(1).fontColor(this.foreground).textAlign(TextAlign.Start);Toggle({type:ToggleType.Switch,isOn:this.cost}).enabled(!this.busy).onChange((value:boolean)=>{this.cost=value;})}.width('100%').padding(18).backgroundColor(this.surface).borderRadius(16)}
   this.row('费用说明','About charges','',()=>{this.explain(this.label('云端费用授权','Cloud cost authorization'),this.label('费用授权默认关闭。云服务可能按存储、请求和流量收费；改变云端目标后需要重新确认。','Charges are disabled by default. Storage, requests and transfer may incur fees. A destination change requires new authorization.'));})
   this.saveButton()
  }else if(this.page==='recovery'){
   this.row('恢复密钥','Recovery key',this.data.configured?this.label('已配置','Configured'):this.label('待配置','Not configured'),()=>{this.explain(this.label('恢复密钥','Recovery keys'),this.label('在自己的电脑生成恢复密钥，只把公钥交给部署管理员。私钥和恢复密码分别离线保管。密钥标识：','Generate recovery keys on your computer. Give the administrator only the public key. Keep the private key and passphrase separately offline. Key ID: ')+(this.data.keyId||'—'));})
   this.row('如何恢复数据','How to restore','',()=>{this.explain(this.label('恢复前的准备','Isolated recovery'),this.label('请让管理员先核对恢复校验单，停止旧服务器，再将数据恢复到新文件夹。恢复后需重新登录并配对设备，之前的设备授权不会自动恢复。','An administrator verifies a trusted receipt, stops the old controller, and restores into a new directory. Old sessions and device authority stay revoked; sign in and pair again.'));})
  }else if(this.page==='history'){
   if(!this.data.jobs.length){Text(this.label('还没有备份记录。开启每日备份或选择立即备份后，可以在这里查看进度。','No backups yet. Schedule a daily backup or start one now to see progress here.')).fontSize(17).fontColor(this.foreground==='#F0F4FC'?'#B5C4DB':'#53667E').width('100%').textAlign(TextAlign.Center).padding({top:48,bottom:48})}
   ForEach(this.data.jobs,(job:BackupJob)=>{Column({space:10}){
    Text(this.stateLabel(job.state)).fontColor(this.foreground).fontWeight(FontWeight.Bold).width('100%').textAlign(TextAlign.Start)
    Text(new Date(job.created).toLocaleString()+' · '+(job.bytes/1048576).toFixed(1)+' MB').fontColor(this.foreground==='#F0F4FC'?'#B5C4DB':'#53667E').fontSize(13)
    ForEach(job.deliveries,(delivery:BackupDelivery)=>{Text(this.label(delivery.target==='family'?'接收电脑':'云端备用',delivery.target==='family'?'Computer':'Cloud fallback')+' · '+this.stateLabel(delivery.state)).fontColor(this.foreground).fontSize(14)},(delivery:BackupDelivery)=>delivery.target)
    if(job.error){Text(job.error).fontColor(this.foreground==='#F0F4FC'?'#FFA8AE':'#AE2943')}
    Button(this.label('查看校验详情','Verification details')).fontColor(this.accent).backgroundColor(Color.Transparent).onClick(()=>{this.explain(this.label('备份校验','Backup verification'),job.fileCount+' '+this.label('个文件','files')+'\nSHA256 '+(job.sha256||'—'));})
    Button(this.label('保存恢复校验单','Save recovery receipt')).fontColor(this.accent).backgroundColor(this.surface).enabled(!!job.confirmed&&!this.busy).onClick(()=>{this.act(()=>this.receipt(job));})
   }.width('100%').alignItems(HorizontalAlign.Start).padding(18).backgroundColor(this.surface).borderRadius(18)},(job:BackupJob)=>job.id+job.state+JSON.stringify(job.deliveries))
  }
  if(this.data.notices.some((notice:BackupNotice)=>!notice.isRead)){
   Text(this.label('有备份提醒待处理','Backup notices need your attention')).fontColor(this.foreground==='#F0F4FC'?'#FFA8AE':'#AE2943').width('100%').textAlign(TextAlign.Start)
   Button(this.label('查看提醒','Review notices')).backgroundColor(this.surface).fontColor(this.accent).onClick(()=>{this.explain(this.label('备份提醒','Backup notices'),this.data.notices.filter((notice:BackupNotice)=>!notice.isRead).map((notice:BackupNotice)=>notice.code).join('\n'));})
   Button(this.label('标为已读','Mark as read')).backgroundColor(this.surface).fontColor(this.accent).onClick(()=>{this.act(async()=>{await this.api.json<Ok>('/backups/notices/read','POST');await this.load();});})
  }
 }.width('100%').alignItems(HorizontalAlign.Start)}
}
