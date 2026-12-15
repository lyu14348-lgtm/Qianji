// Mirror src/Avatar.tsx. A user's or CLI's own portrait takes priority.
@Component
export struct AgentAvatar {
  @Prop name:string='';
  @Prop provider:string='';
  @Prop portrait:string='';
  @Prop diameter:number=42;
  @Prop dark:boolean=false;
  @Prop accent:string='#247BFF';
  @State private failedPortrait:string='';

  private logoSize():number {
    return this.diameter*(this.diameter<=36?23/32:29/44);
  }
  build(){
    Stack(){
      if(this.portrait && this.portrait!==this.failedPortrait){
        Image(this.portrait)
          .width(this.diameter*0.76).height(this.diameter*0.76).objectFit(ImageFit.Cover)
          .onError(()=>{this.failedPortrait=this.portrait;})
      }else if(this.provider==='codex'||this.provider==='qoder'){
        Image(this.provider==='codex'?$r('app.media.codex'):$r('app.media.qoder'))
          .width(this.logoSize()).height(this.logoSize()).objectFit(ImageFit.Contain)
          .invert(this.dark?1:0).blendMode(this.dark?BlendMode.SCREEN:BlendMode.MULTIPLY)
      }else if(this.provider==='antigravity'){
        Image($r('app.media.antigravity')).width(this.logoSize()).height(this.logoSize()).objectFit(ImageFit.Contain)
      }else{
        Text(this.name.slice(0,1)).fontSize(this.diameter*0.45).fontColor(this.accent).fontWeight(FontWeight.Medium)
      }
    }.width(this.diameter).height(this.diameter).borderRadius(this.diameter/2).clip(true)
      .border({width:0.8,color:this.dark?'#40516A':'#DDE5F0'})
      .backgroundColor(this.dark?'#233047':'#FFFFFF')
      .blendMode(BlendMode.SRC_OVER,BlendApplyType.OFFSCREEN).accessibilityText(this.name)
  }
}
