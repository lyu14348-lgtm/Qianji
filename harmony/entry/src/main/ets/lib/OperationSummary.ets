// Keep the full execution payload available alongside the plain-language summary.
export interface OperationArguments {
  url?:string;
  app?:string;
  handle?:string;
}
export interface OperationParameters {
  name?:string;
  arguments?:OperationArguments;
}
export interface SoftwareRequest {
  method:string;
  params:OperationParameters;
}
export interface OperationSummary {
  program:string;
  args:string[];
  cwd:string;
  mcp?:SoftwareRequest;
}

export function operationLabel(summary:OperationSummary,language:string):string {
  const en=language==='en';
  if(!summary.mcp)return en?'Run a command':'运行命令';
  if(summary.mcp.method==='tools/list')return en?'List available tools':'查看可用工具';
  switch(summary.mcp.params?.name){
    case 'open_url':return en?'Open a web page':'打开网页';
    case 'launch_app':return en?'Open an app':'打开应用';
    case 'list_windows':return en?'List visible windows':'查看当前窗口列表';
    case 'inspect_window':return en?'Read window controls':'读取窗口中的控件';
    case 'invoke_element':return en?'Activate a window control':'点击窗口中的控件';
    case 'set_value':return en?'Enter text in a window':'在窗口中填写内容';
    default:return en?'Use a software tool':'操作软件';
  }
}

export function operationTarget(summary:OperationSummary):string {
  const args=summary.mcp?.params?.arguments;
  if(!summary.mcp)return summary.program;
  if(summary.mcp.params?.name==='open_url'&&typeof args?.url==='string')return args.url;
  if(summary.mcp.params?.name==='launch_app'&&typeof args?.app==='string')return args.app;
  return summary.mcp.params?.name||summary.program;
}
