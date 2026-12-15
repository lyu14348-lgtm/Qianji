import { AgentAvatar } from './AgentAvatar';

@Component
export struct AgentProfile {
  @Prop name:string='';
  @Prop provider:string='';
  @Prop portrait:string='';
  @Prop dark:boolean=false;
  @Prop accent:string='#247BFF';
  @Prop language:string='zh-CN';
  @Prop subtitle:string='';
  @Prop section:string='sessions';
  @Prop refreshable:boolean=false;
  onBack:()=>void=()=>{};
  onRefresh:()=>void=()=>{};
  onSelect:(key:string)=>void=()=>{};
  private text(zh:string,en:string):string{return this.language==='en'?en:zh;}
  private muted():string{return this.dark?'#ADBDD2':'#526782';}
  private link():string{return this.dark?'#BBDDFF':'#165CAD';}
  @Builder private tab(key:string,name:string,icon:Resource){
    Button({type:ButtonType.Normal}){
      Column({space:3}){
        SymbolGlyph(icon).fontSize(18).fontColor([this.section===key?this.link():this.muted()])
        Text(name).fontSize(13).fontColor(this.section===key?this.link():this.muted())
          .fontWeight(this.section===key?FontWeight.Medium:FontWeight.Regular).maxLines(1)
      }.justifyContent(FlexAlign.Center).width('100%').height('100%').hitTestBehavior(HitTestMode.None)
    }.height(50).borderRadius(16).layoutWeight(1)
      .backgroundColor(this.section===key?(this.dark?'#334B67':'#FFFFFF'):Color.Transparent)
      .id('profile-'+key).accessibilityText(name).accessibilityDescription(this.section===key?this.text('已选中','Selected'):'')
      .onClick(()=>{if(this.section!==key)this.onSelect(key);})
  }
  build(){
    Column({space:14}){
      Stack({alignContent:Alignment.Top}){
        Column({space:5}){
          AgentAvatar({name:this.name,provider:this.provider,portrait:this.portrait,diameter:76,dark:this.dark,accent:this.accent})
          Text(this.name).fontSize(20).fontWeight(FontWeight.Bold).fontColor(this.dark?'#F0F4FC':'#17253B')
            .textOverflow({overflow:TextOverflow.Ellipsis}).maxLines(1)
          Text(this.subtitle).fontSize(13).fontColor(this.muted()).maxLines(1).textOverflow({overflow:TextOverflow.Ellipsis})
        }.padding({left:42,right:42,top:4}).width('100%')
        Row(){
          Button(){SymbolGlyph($r('sys.symbol.chevron_left')).fontSize(20).fontColor([this.muted()])}
            .width(44).height(44).backgroundColor(Color.Transparent).accessibilityText(this.text('返回','Back')).onClick(()=>this.onBack())
          Blank()
          if(this.refreshable){
            Button(){SymbolGlyph($r('sys.symbol.arrow_clockwise')).fontSize(18).fontColor([this.muted()])}
              .width(44).height(44).backgroundColor(Color.Transparent).accessibilityText(this.text('刷新','Refresh')).onClick(()=>this.onRefresh())
          }
        }.width('100%')
      }.width('100%')
      Row({space:3}){
        this.tab('sessions',this.text('会话','Chats'),$r('sys.symbol.message'))
        this.tab('memory',this.text('记忆','Memory'),$r('sys.symbol.bookmark'))
        this.tab('computer',this.text('电脑','Computer'),$r('sys.symbol.desktop'))
        this.tab('vault',this.text('密码','Passwords'),$r('sys.symbol.lock'))
      }.padding(4).borderRadius(20).width('100%').backgroundColor(this.dark?'#1B2D44':'#E3EAF4')
    }.width('100%')
  }
}
