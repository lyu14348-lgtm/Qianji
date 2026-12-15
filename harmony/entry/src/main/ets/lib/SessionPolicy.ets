import { AgentHandoff, ApprovalLink, ComputerTarget, HandoffChange, Mention, Snapshot, WorkChange, WorkScope, WorkSession, WorkSessions } from './Models';

export function hasCurrentUsage(snapshot:Snapshot,online:boolean):boolean {
  return online&&!snapshot.stale&&['connected','authenticated_subscription','authenticated_other'].includes(snapshot.status);
}

// Display only. An ambiguous group message must never inherit approval from
// the first computer or the first agent. The server still routes the message.
export function groupPreviewTarget(rows:ComputerTarget[],agents:string[],mentions:Mention[],
  selected?:ComputerTarget):ComputerTarget|undefined {
  if(mentions.some((item:Mention)=>item.kind==='all'))return undefined;
  const named=mentions.length?agents.filter((id:string)=>mentions.some((item:Mention)=>item.memberId===id)):agents;
  if(selected&&(!mentions.length||(named.length===1&&named[0]===selected.agentId))){
    return rows.find((row:ComputerTarget)=>row.agentId===selected.agentId&&row.workspaceId===selected.workspaceId&&
      row.grantVersion===selected.grantVersion&&agents.includes(row.agentId));
  }
  if(selected||named.length!==1)return undefined;
  const choices=rows.filter((row:ComputerTarget)=>row.agentId===named[0]);
  return choices.length===1?choices[0]:undefined;
}

export function messageApprovals(links:ApprovalLink[],id:string,sender:string):ApprovalLink[]{
  return links.filter((link:ApprovalLink)=>!!id&&!!link.key&&(
    (link.reminderId===id&&link.agentId===sender)||link.sourceMessageId===id));
}

export function validPrivateInput(kind:string,value:string):boolean {
  if(kind==='phone')return /^\+?[0-9]{6,16}$/.test(value.trim());
  if(kind==='code')return /^[0-9]{4,10}$/.test(value.trim());
  return kind!=='question'||(!!value.trim()&&value.length<=1000);
}

export function nativeSessionHint(provider:string,group:boolean,linked:boolean,language:string,resumed:boolean=true):string {
  const en=language==='en';
  const name=provider==='codex'?'Codex':provider==='qoder'?'Qoder':
    provider==='antigravity'?(en?'Antigravity':'反重力'):'';
  if(!name)return '';
  let hint=linked?(resumed?
    (en?'Resumed on your computer. Send from one device at a time.':'已接上电脑对话。请避免两端同时发送。'):
    (en?'Linked. Send a message to continue once the computer finishes replying.':'已关联，发消息后继续。请等电脑回复完再发送。')):
    (en?'To continue a '+name+' chat, choose an idle conversation in Work sessions on your computer.':
    '想接着聊？请在电脑端千机的「工作会话」里关联一条空闲的 '+name+' 对话。');
  if(!linked&&provider!=='codex')
    hint+=en?' Only conversations in the selected folder appear.':'仅显示当前授权文件夹下的对话。';
  if(!linked&&provider==='antigravity')
    hint+=en?' Chats from the app or code editor are unavailable.':'反重力应用和代码编辑器里单独创建的对话无法接入。';
  if(group)hint+=en?' Use a dedicated group conversation. Members may see earlier content in replies.':
    '请用群专用对话，回复可能向群成员展示原对话内容。';
  return hint;
}

// Never silently bind a new project when the user opened a different agent or
// when the selected folder disappeared. Empty workspace is the chat-only scope.
export function initialWorkspace(targets:ComputerTarget[],agentId:string,preferred:string,chatOnly:boolean):string {
  if(chatOnly)return '';
  const matches=targets.filter((row:ComputerTarget)=>row.agentId===agentId);
  if(preferred)return matches.some((row:ComputerTarget)=>row.workspaceId===preferred)?preferred:'';
  return matches.length===1?matches[0].workspaceId:'';
}

export function workPath(scope:WorkScope):string {
  return '/work-sessions?channelId='+encodeURIComponent(scope.channelId)+'&agentId='+
    encodeURIComponent(scope.agentId)+'&workspaceId='+encodeURIComponent(scope.workspaceId);
}

export function validWorkState(value:WorkSessions,group:boolean):boolean {
  return !!value && value.group===group && Number.isSafeInteger(value.revision) && value.revision>=0 &&
    Array.isArray(value.sessions) && value.sessions.some((row:WorkSession)=>row.id===value.currentId && !!row.id);
}

export function workUpdate(scope:WorkScope,state:WorkSessions,action:string,id:string,
  field:string='',input:string=''):WorkChange|undefined {
  if(!scope.agentId || !scope.channelId || !validWorkState(state,state.group))return undefined;
  const result:WorkChange={channelId:scope.channelId,agentId:scope.agentId,workspaceId:scope.workspaceId,
    revision:state.revision,action:action};
  const text=input.trim();
  if(action==='create'){
    if(!text||text.length>50)return undefined;
    result.title=text;
    return result;
  }
  const item=state.sessions.find((row:WorkSession)=>row.id===id);
  if(!item)return undefined;
  result.id=item.id;
  if(action==='delete')return id!==state.currentId&&!item.linked?result:undefined;
  if(action==='select')return id!==state.currentId?result:undefined;
  if(id!==state.currentId)return undefined;
  if(action==='compact')return result;
  if(action!=='save'||text.length>1800)return undefined;
  // Send one deliberately edited field only. Never echo model summaries or
  // personal notes into the shared project payload.
  if(field==='title'&&text&&text.length<=50&&text!==item.title)result.title=text;
  else if(field==='notes'&&text!==item.notes)result.notes=text;
  else if(field==='personalNotes'&&!state.group&&state.canEditPersonal===true&&text!==state.personalNotes)result.personalNotes=text;
  else if(field==='sharedNotes'&&(state.group||!!scope.workspaceId)&&state.canEditShared===true&&text!==state.sharedNotes)result.sharedNotes=text;
  else return undefined;
  return result;
}

export function handoffChange(channelId:string,row:ComputerTarget,edge:AgentHandoff,enabled:boolean,automatic:boolean):HandoffChange|undefined {
  if(!channelId||row.channelId!==channelId||row.isOwner!==true||!edge.fromAgentId||edge.fromAgentId===row.agentId||
    !Number.isSafeInteger(edge.version)||edge.version<0||!Number.isSafeInteger(row.grantVersion)||row.grantVersion<1||
    !Number.isSafeInteger(edge.fromGrantVersion)||edge.fromGrantVersion<1||
    (enabled===edge.enabled&&automatic===edge.autoApprove)||
    (automatic&&(!enabled||edge.canAutoApprove!==true||row.autoApprove!==true)))return undefined;
  return {channelId:channelId,workspaceId:row.workspaceId,agentId:row.agentId,grantVersion:row.grantVersion,
    fromAgentId:edge.fromAgentId,fromGrantVersion:edge.fromGrantVersion,version:edge.version,
    enabled:enabled,autoApprove:automatic,confirmHandoff:enabled,confirmAutoApprove:automatic};
}

export function matchHandoff(row:ComputerTarget,change:HandoffChange):boolean {
  if(change.agentId!==row.agentId||change.workspaceId!==row.workspaceId||change.grantVersion!==row.grantVersion||
    change.confirmHandoff!==change.enabled||change.confirmAutoApprove!==change.autoApprove)return false;
  return (row.handoffs||[]).some((edge:AgentHandoff)=>edge.fromAgentId===change.fromAgentId&&
    edge.fromGrantVersion===change.fromGrantVersion&&edge.version===change.version&&
    !!handoffChange(change.channelId,row,edge,change.enabled,change.autoApprove));
}

export function approvalExplanation(reason:string,language:string):string {
  const en=language==='en';
  if(reason==='handoff')return en?'This agent handoff needs separate approval.':'本次智能体转交需要你单独确认。';
  if(reason==='other_member')return en?'Another member requested this action.':'任务由其他成员发起，需要电脑所有人确认。';
  if(reason==='earlier_task')return en?'The task started before auto-approval was enabled.':'任务发起时还未开启自动审批。';
  if(reason==='manual')return en?'This action requires approval under the current settings.':'本次操作按当前设置需要逐次确认。';
  return '';
}
